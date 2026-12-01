

### 1. 最核心的旗標（必開）

在 Chrome 網址列輸入並前往：

text
chrome://flags/#enable-webmcp-testing
選項名稱：WebMCP for testing
設定值：改為 Enabled

### 2. 建議一併開啟的底層旗標（推薦）

在某些版本若尚未完全開放，建議同時開啟實驗性網頁平台特性：

text
chrome://flags/#enable-experimental-web-platform-features
選項名稱：Experimental Web Platform features
設定值：改為 Enabled

### 現在馬上試試看（在 DevTools 測試）：

- 人類
重新整理頁面，看到畫面上有一個「使用者登入模組（目前未登入）」。
打開 DevTools > Application > WebMCP，在左下角 Available tools 會看到新增加的工具：
點擊 user_login。
在右下角的 parameters 輸入：
username: admin@example.com
password: 123456
點擊 Run tool。
觀察網頁：
左側網頁狀態瞬間變成綠色的 「已登入」，並顯示 「歡迎回來，admin！身份權限：Administrator」！
再點擊 user_logout 並點 Run tool：
網頁立刻切回「未登入」的表單狀態。

這就是 WebMCP 的威力：AI Agent 不需要模擬滑鼠去找輸入框、打字、按按鈕；它直接透過這些規範好的 Tool 與前端 JavaScript 互動，且畫面會即時同步給正在看螢幕的使用者。

### agent prompt

1. https://bnmghjtyu0.github.io/web_mcp_login_demo/ 測試登入流程 user_login 帳密 admin@example.com / 123456


### 參考資料
- https://developer.chrome.com/docs/devtools/application/webmcp?hl=zh-tw