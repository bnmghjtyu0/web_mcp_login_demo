import { LlmAgent, Workflow } from "@google/adk";
import {
  McpServerConfig,
  createMultiMcpTools,
} from "./shared/create-mcp.tool";
import { createWebMcpBridgeTools } from "./shared/webmcp.tool";
import { OmlxModel } from "./shared/omlx";

// 1. 本地模型設定 (oMLX Gemma)
// 注意：請確認 .env 中變數名稱為 OMLX_API_KEY（若原專案就是 OMXL_API_KEY 可依需求改回）
const model = new OmlxModel({
  model: "mlx-community--gemma-4-12b-it-4bit",
  temperature: 0.1,
  apiKey: process.env.OMLX_API_KEY || process.env.OMXL_API_KEY,
});

// 2. 啟動 Chrome DevTools MCP 連線（啟用實驗性 WebMCP 支援）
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
      "--categoryExperimentalWebmcp",
    ],
  },
];

const { mcpTools, clients, cleanup: cleanupMcp } =
  await createMultiMcpTools(mcpConfigs);

// 3. 建立專屬的 WebMCP 原生工具（橋接 Chrome DevTools Client）
const webMcpTools = createWebMcpBridgeTools(
  () => clients["chrome_devtools"] || clients["chrome-devtools"]
);


console.log(
  "🛠️ [ADK Agent] 已載入工具：\n" +
    [
      ...webMcpTools.map((t) => `🌟 [WebMCP] ${t.name}`),
      ...mcpTools.map((t) => `🔧 [DevTools] ${t.name}`),
    ].join("\n")
);

// 4. 定義結合 WebMCP 與瀏覽器控制的 Agent
const safeMcpTools = mcpTools.filter(
  (t) => !t.name.includes("evaluate_script") && !t.name.includes("select_page")
);

export const webMcpAgent = new LlmAgent({
  name: "webMcpAgent",
  model,
  instruction: `
你是一個專業的 WebMCP 智慧網頁代理人，負責透過瀏覽器自動化與頁面內建的 WebMCP 工具完成使用者任務。

【核心執行流程】
1. **開啟網頁**：
   - 收到使用者提供的網址時，呼叫 \`mcp_chrome_devtools_new_page\` 開啟網頁。
2. **探索 WebMCP 工具**：
   - 呼叫 \`list_webmcp_tools\` 取得目前頁面可用的 WebMCP 工具清單與參數 Schema。
   - 切勿自行呼叫 \`evaluate_script\` 或 \`select_page\`。
3. **執行目標操作**：
   - 依工具規格呼叫對應的 \`webmcp_*\` 工具（例如 \`webmcp_login\` 並帶入帳號密碼）完成操作。
   - 嚴格遵守參數型別與必填欄位，不可傳入 \`undefined\`。
4. **立刻回報並結束**：
   - 只要目標 \`webmcp_*\` 工具回傳成功，立即停止呼叫任何其他工具，直接以繁體中文清楚、親切地向使用者回報執行結果與目前狀態。
   - 勿重複呼叫相同工具，也勿在完成後再切換分頁或執行額外操作。
  `.trim(),
  tools: [...webMcpTools, ...safeMcpTools],
  includeContents: "default",
});

// 5. 導出 Workflow
export const rootAgent = new Workflow({
  name: "webmcp-pipeline",
  edges: [["START", webMcpAgent]],
});

// 6. 註冊程序退出清理，避免 Chrome / npx 子行程殘留
let isCleaningUp = false;
async function handleShutdown(signal: string) {
  if (isCleaningUp) return;
  isCleaningUp = true;
  console.log(`\n🧹 [ADK Agent] 收到 ${signal}，正在清理 MCP 與瀏覽器連線...`);
  try {
    if (typeof cleanupMcp === "function") {
      await cleanupMcp();
    }
  } catch (err) {
    console.error("❌ [ADK Agent] 清理 MCP 連線時發生錯誤：", err);
  } finally {
    process.exit(0);
  }
}

process.once("SIGINT", () => void handleShutdown("SIGINT"));
process.once("SIGTERM", () => void handleShutdown("SIGTERM"));