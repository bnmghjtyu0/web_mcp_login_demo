import { FunctionTool } from '@google/adk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { z } from 'zod';

/**
 * 建立專門調用網頁 WebMCP 的 ADK 工具
 * 透過 chrome-devtools MCP 連線，在瀏覽器上下文直接執行原生 (navigator.modelContext || document.modelContext)
 */
export function createWebMcpBridgeTools(getClient: () => Client | undefined): FunctionTool[] {
  async function evalInBrowser(code: string) {
    const client = getClient();
    if (!client) {
      throw new Error('Chrome DevTools MCP Client 尚未就緒');
    }
    const response = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `async () => {
          ${code}
        }`
      }
    });
    return response.content;
  }

  // 1. 原生 WebMCP 登入工具
  const webmcpLogin = new FunctionTool({
    name: 'webmcp_login',
    description: '【WebMCP 專用】在當前 Chrome 網頁上直接調用前端註冊的 user_login 工具進行登入。不需爬取 DOM 或填表單！',
    parameters: z.object({
      username: z.string().describe('使用者帳號或 Email，例如 admin@example.com'),
      password: z.string().describe('使用者密碼'),
    }),
    execute: async ({ username, password }) => {
      console.log(`🚀 [WebMCP Bridge] 執行 user_login -> username: ${username}`);
      const code = `
        const ctx = navigator.modelContext || document.modelContext;
        if (!ctx || typeof ctx.executeTool !== 'function') {
          return { success: false, error: '此網頁未偵測到 modelContext.registerTool，請確認已啟用 WebMCP 旗標' };
        }
        return await ctx.executeTool('user_login', ${JSON.stringify({ username, password })});
      `;
      const res = await evalInBrowser(code);
      return JSON.stringify(res, null, 2);
    }
  });

  // 2. 原生 WebMCP 登出工具
  const webmcpLogout = new FunctionTool({
    name: 'webmcp_logout',
    description: '【WebMCP 專用】在當前 Chrome 網頁上直接調用前端註冊的 user_logout 工具執行登出。',
    parameters: z.object({}),
    execute: async () => {
      console.log('🚀 [WebMCP Bridge] 執行 user_logout');
      const code = `
        const ctx = navigator.modelContext || document.modelContext;
        if (!ctx || typeof ctx.executeTool !== 'function') {
          return { success: false, error: '此網頁未偵測到 modelContext' };
        }
        return await ctx.executeTool('user_logout', {});
      `;
      const res = await evalInBrowser(code);
      return JSON.stringify(res, null, 2);
    }
  });

  // 3. 原生 WebMCP 查詢使用者狀態
  const webmcpGetStatus = new FunctionTool({
    name: 'webmcp_get_user_status',
    description: '【WebMCP 專用】查詢當前網頁是否已經登入，取得登入者資訊。',
    parameters: z.object({}),
    execute: async () => {
      console.log('🚀 [WebMCP Bridge] 執行 get_user_status');
      const code = `
        const ctx = navigator.modelContext || document.modelContext;
        if (!ctx || typeof ctx.executeTool !== 'function') {
          return { success: false, error: '此網頁未偵測到 modelContext' };
        }
        return await ctx.executeTool('get_user_status', {});
      `;
      const res = await evalInBrowser(code);
      return JSON.stringify(res, null, 2);
    }
  });

  // 4. 通用 WebMCP 工具呼叫（支援 search_system_design_topics 或任何自訂工具）
  const webmcpCallTool = new FunctionTool({
    name: 'webmcp_call_tool',
    description: '【WebMCP 專用】在當前網頁上直接呼叫任意 WebMCP 註冊的工具（例如 search_system_design_topics）。',
    parameters: z.object({
      toolName: z.string().describe('網頁上註冊的工具名稱'),
      args: z.record(z.any()).optional().describe('傳遞給工具的參數物件')
    }),
    execute: async ({ toolName, args = {} }) => {
      console.log(`🚀 [WebMCP Bridge] 呼叫通用工具: ${toolName}`, args);
      const code = `
        const ctx = navigator.modelContext || document.modelContext;
        if (!ctx || typeof ctx.executeTool !== 'function') {
          return { success: false, error: '此網頁未偵測到 modelContext' };
        }
        return await ctx.executeTool(${JSON.stringify(toolName)}, ${JSON.stringify(args)});
      `;
      const res = await evalInBrowser(code);
      return JSON.stringify(res, null, 2);
    }
  });

  // 5. 檢視網頁上有哪些 WebMCP 工具
  const webmcpListTools = new FunctionTool({
    name: 'webmcp_list_page_tools',
    description: '【WebMCP 專用】取得當前網頁暴露給 AI 的所有 WebMCP 工具清單與說明規格。',
    parameters: z.object({}),
    execute: async () => {
      console.log('🚀 [WebMCP Bridge] 取得網頁 WebMCP 工具清單');
      const code = `
        const ctx = navigator.modelContext || document.modelContext;
        if (!ctx || typeof ctx.getTools !== 'function') {
          return { tools: [], error: '此網頁未偵測到 modelContext' };
        }
        return await ctx.getTools();
      `;
      const res = await evalInBrowser(code);
      return JSON.stringify(res, null, 2);
    }
  });

  return [webmcpLogin, webmcpLogout, webmcpGetStatus, webmcpCallTool, webmcpListTools];
}
