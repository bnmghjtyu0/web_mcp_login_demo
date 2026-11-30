import { LlmAgent, Workflow } from "@google/adk";
import {
  McpServerConfig,
  createMultiMcpTools,
} from "./shared/create-mcp.tool";
import { createWebMcpBridgeTools } from "./shared/webmcp.tool";
import { OmlxModel } from "./shared/omlx";

// 1. 本地模型設定 (oMLX Gemma)
const model = new OmlxModel({
  model: 'mlx-community--gemma-4-12b-it-4bit',
  temperature: 0.1,
  apiKey: process.env.OMXL_API_KEY,
});

// 2. 啟動 Chrome DevTools MCP 連線（透過 --chromeArg 強制將 WebMCP 旗標注入給自動化 Chrome 實例）
const mcpConfigs: McpServerConfig[] = [
  {
    name: "chrome_devtools",
    command: "npx",
    args: [
      "-y",
      "chrome-devtools-mcp@latest",
      "--no-usage-statistics",
      "--chromeArg=--enable-features=WebMCPTesting,WebMCP",
      "--chromeArg=--enable-experimental-web-platform-features",
    ],
  },
];

const { mcpTools, clients, cleanup: cleanupMcp } = await createMultiMcpTools(mcpConfigs);

// 3. 建立專屬的 WebMCP 原生工具（做法 2：直接暴露 webmcp_login / webmcp_logout 等工具）
const webMcpTools = createWebMcpBridgeTools(() => clients["chrome_devtools"] || clients["chrome-devtools"]);

console.log("🛠️ [ADK Agent] 已載入工具：", [
  ...webMcpTools.map(t => `🌟 [WebMCP] ${t.name}`),
  ...mcpTools.map(t => t.name)
].join("\n"));

// 4. 定義結合 WebMCP 與瀏覽器控制的 Agent（做法 1 + 做法 2）
export const webMcpAgent = new LlmAgent({
  name: "webMcpAgent",
  model,
  instruction: `
你是一個專業的 WebMCP 智慧網頁代理人。
使用者會要求你操作支援 WebMCP 的新一代網頁。請嚴格遵守以下流程：

【核心流程】
1. **導航頁面**：收到使用者提供的網址時，先呼叫 \`mcp_chrome_devtools_new_page\` 開啟網頁。
2. **【核心規範】WebMCP 優先，嚴禁爬取表單**：
   - 當使用者要求「登入」、「登出」或「查詢狀態」時，**絕對不要**使用 \`mcp_chrome_devtools_fill_form\` 或 \`mcp_chrome_devtools_click\` 模擬點擊輸入框！
   - **做法 2（首選工具）**：直接呼叫專屬的 WebMCP 工具：
     - 登入：呼叫 \`webmcp_login(username, password)\`
     - 登出：呼叫 \`webmcp_logout()\`
     - 查狀態：呼叫 \`webmcp_get_user_status()\`
     - 呼叫任意網頁工具（如 search_system_design_topics）：呼叫 \`webmcp_call_tool(toolName, args)\`
   - **做法 1（備用指令）**：你也可以呼叫 \`mcp_chrome_devtools_evaluate_script\` 執行：
     \`() => (navigator.modelContext || document.modelContext).executeTool('user_login', { username, password })\`
3. **回報結果**：工具執行完畢後，親切地回覆使用者當前的登入/操作狀態。
  `.trim(),
  tools: [...webMcpTools, ...mcpTools],
  includeContents: "default",
});

// 5. 導出 Workflow
export const rootAgent = new Workflow({
  name: "webmcp-pipeline",
  edges: [
    ["START", webMcpAgent],
  ],
});
