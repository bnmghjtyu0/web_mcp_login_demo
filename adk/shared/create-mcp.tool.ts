import { FunctionTool } from '@google/adk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';

// 1. 定義 MCP Server 設定介面
export interface McpServerConfig {
  name: string; // 例如: "playwright", "filesystem", "github"
  command: string; // 例如: "npx"
  args: string[]; // 例如: ["-y", "@playwright/mcp@latest", "--headless"]
  env?: Record<string, string>; // 可選環境變數
  cwd?: string;
}

/** 建立多個 MCP Server 工具整合 */
export async function createMultiMcpTools(serverConfigs: McpServerConfig[]): Promise<{
  mcpTools: FunctionTool[];
  clients: Record<string, Client>;
  cleanup: () => Promise<void>;
}> {
  console.log(`🔌 正在初始化 ${serverConfigs.length} 個 MCP Server 連線...`);

  const allTools: FunctionTool[] = [];
  const clients: Record<string, Client> = {};
  const cleanupTasks: Array<() => Promise<void>> = [];

  // 使用 Promise.all 平行連接所有 MCP Server
  await Promise.all(
    serverConfigs.map(async (config) => {
      try {
        console.log(` 🚀 啟動 MCP Server: [${config.name}] ...`);

        const transport = new StdioClientTransport({
          command: config.command,
          args: config.args,
          env: config.env ? { ...process.env, ...config.env } : undefined,
          cwd: config.cwd,
        });

        const mcpClient = new Client(
          { name: `adk-${config.name}-client`, version: '1.0.0' },
          { capabilities: { tools: {} } }
        );

        await mcpClient.connect(transport);
        const { tools } = await mcpClient.listTools();

        // 儲存 client 以供 Bridge Tools 使用
        clients[config.name] = mcpClient;

        // 將該 Server 的工具封裝為 ADK FunctionTool
        const mappedTools = tools.map((tool) => {
          // 加上 server 名稱做前綴，避免不同 Server 工具名稱碰撞 (例如 mcp_filesystem_read_file)
          const toolName = `mcp_${config.name}_${tool.name}`;
          const inputSchema = tool.inputSchema ? { ...tool.inputSchema } : undefined;
          if (inputSchema && '$schema' in inputSchema) {
            delete (inputSchema as any).$schema;
          }

          return new FunctionTool({
            name: toolName,
            description: `[${config.name}] ${tool.description || tool.name}`,
            parameters:
              inputSchema && Object.keys(inputSchema).length > 0
                ? (inputSchema as any)
                : z.object({}).passthrough(),
            execute: async (params: Record<string, any>) => {
              try {
                console.log(`  [MCP Tool Call] -> ${toolName}`, params);
                const response = await mcpClient.callTool({
                  name: tool.name,
                  arguments: params || {},
                });
                return JSON.stringify(response.content, null, 2);
              } catch (err: any) {
                return `❌ MCP 工具執行失敗 (${toolName})：${err.message}`;
              }
            },
          });
        });

        allTools.push(...mappedTools);

        // 註冊該 Client 的清理邏輯
        cleanupTasks.push(async () => {
          try {
            console.log(` 🧹 關閉 MCP Client: [${config.name}] ...`);
            await mcpClient.close();
          } catch (e) {
            console.error(`關閉 [${config.name}] 時發生錯誤:`, e);
          }
        });

        console.log(` ✅ [${config.name}] 成功載入 ${tools.length} 個工具。`);
      } catch (err: any) {
        console.error(` 💥 MCP Server [${config.name}] 連線失敗:`, err.message);
      }
    })
  );

  return {
    mcpTools: allTools,
    clients,
    cleanup: async () => {
      console.log('🧹 正在清理所有 MCP Server 連線...');
      await Promise.all(cleanupTasks.map((task) => task()));
    },
  };
}
