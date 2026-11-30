import { BaseLlm, BaseLlmConnection, LlmRequest, LlmResponse } from '@google/adk';

export class OmlxModel extends BaseLlm {
  public baseUrl: string;
  public apiKey?: string;
  public maxTokens: number;
  public contextWindow: number;
  public temperature: number;

  constructor(options: {
    model: string;
    baseUrl?: string;
    apiKey?: string;
    maxTokens?: number;
    contextWindow?: number;
    temperature?: number;
  }) {
    super({ model: options.model });
    this.baseUrl = options.baseUrl || 'http://localhost:8080/v1';
    this.apiKey = options.apiKey || process.env.OMLX_API_KEY;
    this.maxTokens = options.maxTokens || 8192;
    this.contextWindow = options.contextWindow || 16384;
    this.temperature = options.temperature ?? 0.1;
  }

  async connect(llmRequest: LlmRequest): Promise<BaseLlmConnection> {
    return {
      async send(request: LlmRequest): Promise<void> {},
      async close(): Promise<void> {},
      on(event: string, listener: (...args: any[]) => void) {
        return this;
      },
    } as unknown as BaseLlmConnection;
  }

  /** 若模型把原本要放進 JSON 字串的內容直接印成純文字，且包含明顯的 " 與 \n 字面跳脫， 嘗試安全還原（若還原失敗則保留原文字）。 */
  private sanitizeAccidentalJsonEscapes(text: string): string {
    if (!text) return text;
    const hasEscapedQuote = text.includes('\\"');
    const hasEscapedNewline = text.includes('\\n');

    if (hasEscapedQuote && hasEscapedNewline) {
      try {
        return JSON.parse(`"${text.replace(/"/g, '\\"')}"`);
      } catch {
        return text.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      }
    }
    return text;
  }

  async *generateContentAsync(
    llmRequest: LlmRequest,
    stream?: boolean,
    abortSignal?: AbortSignal
  ): AsyncGenerator<LlmResponse, void, any> {
    const messages: any[] = [];
    // 用於讓 assistant 的 tool_calls.id 與後續 tool 訊息的 tool_call_id 保持一致
    const pendingCallIdsByName = new Map<string, string[]>();

    // 1. System Instruction 轉化
    if (llmRequest.config?.systemInstruction) {
      const sysText =
        typeof llmRequest.config.systemInstruction === 'string'
          ? llmRequest.config.systemInstruction
          : (llmRequest.config.systemInstruction as any).parts?.[0]?.text;

      if (sysText) {
        messages.push({
          role: 'system',
          content: sysText,
        });
      }
    }

    // 2. 完整轉化 ADK 對話歷史 (支援 Text, Inline Vision, FunctionCall 與 Tool Result)
    (llmRequest.contents || []).forEach((content: any, contentIdx: number) => {
      const role = content.role === 'model' ? 'assistant' : content.role;
      const parts: any[] = content.parts || [];

      const textAndImageParts: any[] = [];
      let hasImage = false;

      parts.forEach((part: any, partIdx: number) => {
        if (part.functionCall) {
          const fnName = part.functionCall.name;
          const callId =
            part.functionCall.id || `call_${fnName}_${contentIdx}_${partIdx}_${Date.now()}`;

          const queue = pendingCallIdsByName.get(fnName) || [];
          queue.push(callId);
          pendingCallIdsByName.set(fnName, queue);

          messages.push({
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: callId,
                type: 'function',
                function: {
                  name: fnName,
                  arguments: JSON.stringify(part.functionCall.args || {}),
                },
              },
            ],
          });
        } else if (part.functionResponse) {
          const fnName = part.functionResponse.name;
          const queue = pendingCallIdsByName.get(fnName);
          const matchedCallId =
            part.functionResponse.id ||
            (queue && queue.length > 0 ? queue.shift() : undefined) ||
            `call_${fnName}_fallback`;

          messages.push({
            role: 'tool',
            tool_call_id: matchedCallId,
            content:
              typeof part.functionResponse.response === 'string'
                ? part.functionResponse.response
                : JSON.stringify(part.functionResponse.response),
          });
        } else if (part.text !== undefined) {
          textAndImageParts.push({ type: 'text', text: part.text });
        } else if (part.inlineData) {
          hasImage = true;
          const mimeType = part.inlineData.mimeType || 'image/jpeg';
          const base64Data = part.inlineData.data;
          textAndImageParts.push({
            type: 'image_url',
            image_url: {
              url: `data:${mimeType};base64,${base64Data}`,
            },
          });
        }
      });

      if (textAndImageParts.length > 0) {
        messages.push({
          role: role,
          content: hasImage ? textAndImageParts : textAndImageParts.map((c) => c.text).join('\n'),
        });
      }
    });

    // 3. 轉譯 Tools Schema
    let tools: any[] | undefined = undefined;
    if (llmRequest.config?.tools && llmRequest.config.tools.length > 0) {
      tools = llmRequest.config.tools
        .map((tool: any) => {
          const declarations = tool.functionDeclarations || [tool];
          return declarations.map((decl: any) => ({
            type: 'function',
            function: {
              name: decl.name,
              description: decl.description || '',
              parameters: decl.parameters || { type: 'object', properties: {} },
            },
          }));
        })
        .flat();
    }

    // 4. 發送請求至 oMLX (OpenAI-compatible API)
    const isStream = stream ?? true;
    const requestBody: Record<string, any> = {
      model: this.model,
      messages: messages,
      max_tokens: this.maxTokens,
      temperature: this.temperature,
      stream: isStream,
    };

    if (tools && tools.length > 0) {
      requestBody.tools = tools;
      requestBody.tool_choice = 'auto';
    }

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: abortSignal,
      });
    } catch (err: any) {
      console.error('💥 oMLX fetch 失敗詳細原因 (cause):', err.cause || err);
      throw new Error(`無法連線至 oMLX (${this.baseUrl}): ${err.cause?.message || err.message}`);
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`oMLX API error (${response.status}): ${errText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    const isSSE = contentType.includes('text/event-stream') || isStream;

    // 5. 處理 SSE 串流 (Server-Sent Events)
    if (isSSE && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const toolCallsMap = new Map<number, { id: string; name: string; arguments: string }>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(':')) continue;
          if (trimmed === 'data: [DONE]') continue;

          if (trimmed.startsWith('data: ')) {
            try {
              const chunk = JSON.parse(trimmed.slice(6));
              const choice = chunk.choices?.[0];
              const delta = choice?.delta;

              if (delta?.tool_calls) {
                for (const tc of delta.tool_calls) {
                  const idx = tc.index ?? 0;
                  if (!toolCallsMap.has(idx)) {
                    toolCallsMap.set(idx, {
                      id: tc.id || '',
                      name: tc.function?.name || '',
                      arguments: tc.function?.arguments || '',
                    });
                  } else {
                    const item = toolCallsMap.get(idx)!;
                    if (tc.id) item.id += tc.id;
                    if (tc.function?.name) item.name += tc.function.name;
                    if (tc.function?.arguments) item.arguments += tc.function.arguments;
                  }
                }
              } else if (delta?.content) {
                const textChunk = delta.content;
                yield {
                  content: {
                    role: 'model',
                    parts: [{ text: textChunk }],
                  },
                } as unknown as LlmResponse;
              }
            } catch (e) {
              console.warn('[oMLX SSE JSON parse warning]:', trimmed, e);
            }
          }
        }
      }

      // 檢查殘留 buffer
      if (buffer.trim().startsWith('data: ') && buffer.trim() !== 'data: [DONE]') {
        try {
          const chunk = JSON.parse(buffer.trim().slice(6));
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              if (!toolCallsMap.has(idx)) {
                toolCallsMap.set(idx, {
                  id: tc.id || '',
                  name: tc.function?.name || '',
                  arguments: tc.function?.arguments || '',
                });
              } else {
                const item = toolCallsMap.get(idx)!;
                if (tc.id) item.id += tc.id;
                if (tc.function?.name) item.name += tc.function.name;
                if (tc.function?.arguments) item.arguments += tc.function.arguments;
              }
            }
          } else if (delta?.content) {
            yield {
              content: {
                role: 'model',
                parts: [{ text: delta.content }],
              },
            } as unknown as LlmResponse;
          }
        } catch {}
      }

      // 如果有 Tool Calls，在串流結束後完成組裝並發送
      if (toolCallsMap.size > 0) {
        const functionCalls = Array.from(toolCallsMap.values()).map((tc, idx) => {
          console.log(`[oMLX raw arguments #${idx}] (${tc.name}):`, tc.arguments);

          let args: Record<string, any> = {};
          try {
            args = tc.arguments ? JSON.parse(tc.arguments) : {};
          } catch (e) {
            console.error('❌ Failed to parse tool arguments:', tc.arguments, e);
          }

          // 🛡️ 自動過濾本地模型多重跳脫產生的 \" 問題
          for (const [key, val] of Object.entries(args)) {
            if (typeof val === 'string' && val.includes('\\"')) {
              args[key] = val.replace(/\\"/g, '"');
            }
          }

          return {
            id: tc.id || `call_${tc.name}_${idx}_${Date.now()}`,
            name: tc.name,
            args: args,
          };
        });

        yield {
          content: {
            role: 'model',
            parts: functionCalls.map((fc: any) => ({ functionCall: fc })),
          },
        } as unknown as LlmResponse;
        return;
      }

      return;
    }

    // 6. 處理非串流回應 (Non-Streaming JSON)
    const data = await response.json();
    const choice = data.choices?.[0];
    const message = choice?.message;

    // 7. 處理 Tool Calls
    if (message?.tool_calls && message.tool_calls.length > 0) {
      const functionCalls = message.tool_calls.map((tc: any, idx: number) => {
        console.log(`[oMLX raw arguments #${idx}] (${tc.function?.name}):`, tc.function?.arguments);

        let args: Record<string, any> = {};
        try {
          args =
            typeof tc.function.arguments === 'string'
              ? JSON.parse(tc.function.arguments)
              : tc.function.arguments || {};
        } catch (e) {
          console.error('❌ Failed to parse tool arguments:', tc.function.arguments, e);
        }

        // 🛡️ 自動過濾本地模型（如 Gemma / Qwen）多重跳脫產生的 \" 問題
        for (const [key, val] of Object.entries(args)) {
          if (typeof val === 'string' && val.includes('\\"')) {
            args[key] = val.replace(/\\"/g, '"');
          }
        }

        return {
          id: tc.id,
          name: tc.function.name,
          args: args,
        };
      });

      yield {
        content: {
          role: 'model',
          parts: functionCalls.map((fc: any) => ({ functionCall: fc })),
        },
      } as unknown as LlmResponse;

      return;
    }

    // 8. 一般文字回應處理
    const rawContent = message?.content || '';
    console.log('[oMLX raw content]:', rawContent);
    const responseText = this.sanitizeAccidentalJsonEscapes(rawContent);

    yield {
      content: {
        role: 'model',
        parts: [{ text: responseText }],
      },
    } as unknown as LlmResponse;
  }
}
