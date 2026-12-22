# 「？」說明系統

頁面上每個功能旁的「？」都會打開一篇說明，就是你現在看的這種視窗。說明內容是 `explain/<主題>.md` 這些 Markdown 檔，`js/help.js` 讀進來以後把每個 `##` 切成一個分頁。改說明只要編輯 Markdown，不用動程式。

試試看：右上角 📘 實作說明會列出全部主題；網址加上 `?help=demo-mode` 會直接打開「Demo 模式」，加上 `?guide=1` 會直接打開總覽。

## 流程

```mermaid
sequenceDiagram
  participant U as 使用者
  participant H as help.js
  participant F as explain/<主題>.md
  participant S as Site.renderMarkdown
  U->>H: 點 data-help="demo-mode" 的按鈕
  H->>H: 快取有就直接用
  H->>F: Site.fetchText('explain/demo-mode.md')
  F-->>H: Markdown 文字
  H->>H: parse：# 標題、簡介、每個 ## 一個分頁
  H->>S: 渲染目前的分頁
  S->>S: marked 轉 HTML
  S->>S: mermaid 區塊換成圖，其他程式碼用 highlight.js 上色
  S-->>U: 顯示分頁、上一篇、下一篇、全部說明
```

## 本站實作

**任何地方的「？」都能開說明**：不用每個按鈕各自綁事件，`js/help.js` 在 document 上用一個委派處理所有 `[data-help]`。功能模組只要輸出 `UI.help('demo-mode')` 產生的按鈕就好。

```js
// projects/meal-draw/js/help.js（節錄）
document.addEventListener('click', function (e) {
  var h = e.target.closest('[data-help]');
  if (h) { e.preventDefault(); e.stopPropagation(); open(h.getAttribute('data-help'), h.getAttribute('data-tab')); return; }
  // ……分頁、上一篇、下一篇、全部說明、關閉
}, true);
```

**`##` 切分頁**：第一個 `#` 是標題，`##` 之前的文字是簡介，之後每個 `##` 是一個分頁。程式碼區塊（三個反引號之間）裡的 `#` 不算標題，Java 註解或 shell 指令才不會被切開。

```js
// projects/meal-draw/js/help.js（節錄）
function parse(md) {
  md = md.replace(/\r\n/g, '\n');
  var title = '', intro = '', sections = [], current = null, fence = false;
  md.split('\n').forEach(function (line) {
    if (/^```/.test(line)) fence = !fence;           // 程式碼區塊裡的 # 不是標題
    var h1 = !fence && /^# (.+)$/.exec(line), h2 = !fence && /^## (.+)$/.exec(line);
    if (h1 && !title) { title = h1[1].trim(); return; }
    if (h2) { current = { name: h2[1].trim(), body: '' }; sections.push(current); return; }
    if (current) current.body += line + '\n';
    else intro += line + '\n';
  });
  return { title: title, intro: intro.trim(), sections: sections };
}
```

**只畫最後點的那篇**：讀過的說明有快取，沒讀過的要等 fetch。連點兩篇時，後點的那篇如果有快取會先畫好，先點的那篇晚回來又把它蓋掉。所以每次開說明或總覽都把序號加一，回應回來時序號不是最新的就丟掉：

```js
// projects/meal-draw/js/help.js（節錄）
function open(id, tabName) {
  var my = ++seq;
  var el = UI.$('helpModal');
  UI.modal('helpModal', header('載入中…') + '</div>');
  load(id).then(function (doc) {
    if (my !== seq) return;
    currentDoc = doc;
    // ……
```

**主題清單**：`TOPICS` 同時決定總覽的分組、建議閱讀順序，以及每篇底下的「上一篇／下一篇」。`hint` 寫去哪裡點、怎麼試。

```js
// projects/meal-draw/js/help.js（節錄）
var TOPICS = [
  { id: 'architecture', group: '基礎架構', title: '整體架構：從 Spring Boot 搬進瀏覽器', hint: '標題下面那段說明文字旁的 ?；先看這篇，再打開右上角 🛠 API 看 demoInfo 與 guestDraw 兩種請求' },
  // ……
];
```

**渲染**：用整個網站共用的 `/assets/js/site.js`。marked 轉 HTML；語言標成 `mermaid` 的區塊換成圖，mermaid 第一次用到才從 CDN 載入；其他程式碼交給 highlight.js。圖的配色讀頁面的 CSS 變數，所以這裡的圖是夜市的紅與米色。

```js
// assets/js/site.js（節錄）
function renderMarkdown(md, el) {
  if (!window.marked) { el.textContent = md; return Promise.resolve(); }
  el.classList.add('markdown');
  el.innerHTML = window.marked.parse(md.replace(/<!--\s*more\s*-->/g, ''));
  el.querySelectorAll('pre code').forEach(function (code) {
    if (code.classList.contains('language-mermaid')) {
      var div = document.createElement('div');
      div.className = 'mermaid';
      div.textContent = code.textContent;
      code.parentNode.replaceWith(div);
    } else if (window.hljs) {
      window.hljs.highlightElement(code);
    }
  });
  return renderMermaid(el);
}
```

**網址參數**：作品集或日誌可以用連結直接打開某篇說明。只接受 `TOPICS` 裡登記過的主題，亂填的值不會拿去組檔名。

```js
// projects/meal-draw/js/main.js（節錄）
var params = new URLSearchParams(location.search);
var helpId = params.get('help');
if (helpId && Help.topics.some(function (t) { return t.id === helpId; })) Help.open(helpId);
else if (params.get('guide') === '1') Help.guide();
```

## Java 對照

meal-draw 沒有這種逐功能的說明視窗。它讓 API 自己說明自己的做法是 springdoc：啟動後到 `/swagger-ui.html` 看每個端點，Java 版有登入，按右上角「Authorize」貼上 JWT 就能呼叫需要登入的端點。

```java
// meal-draw：src/main/java/tw/mealdraw/config/OpenApiConfig.java
/** Swagger UI 的「Authorize」按鈕：貼上登入拿到的 JWT，之後的請求都帶 Bearer token。 */
@Configuration
public class OpenApiConfig {

    static final String BEARER = "bearerAuth";

    @Bean
    OpenAPI mealDrawOpenApi() {
        return new OpenAPI()
                .info(new Info().title("吃什麼抽抽樂 API").version("mvp"))
                .components(new Components().addSecuritySchemes(BEARER, new SecurityScheme()
                        .type(SecurityScheme.Type.HTTP).scheme("bearer").bearerFormat("JWT")))
                .addSecurityItem(new SecurityRequirement().addList(BEARER));
    }
}
```

Swagger UI 的路徑要對所有人開放，寫在 `SecurityConfig` 的 `permitAll()` 裡：

```java
// meal-draw：src/main/java/tw/mealdraw/config/SecurityConfig.java（節錄）
.requestMatchers("/", "/index.html", "/app.js", "/app.css", "/admin.html", "/admin.js",
        "/favicon.ico", "/error",
        "/api/auth/**", "/api/guest/**",
        "/swagger-ui/**", "/swagger-ui.html", "/v3/api-docs/**").permitAll()
```

兩者分工不同：Swagger 從程式產生，說的是「有哪些端點、參數長怎樣」；這裡的說明是人寫的，說的是「為什麼這樣設計、Java 版怎麼寫」。這個部落格版沒有 HTTP 端點，對應 Swagger「實際呼叫看回應」的是右上角 🛠 API 紀錄。

## 概念對照

| 本站 | meal-draw / Spring | 說明 |
|---|---|---|
| `explain/*.md` | 設計文件、README | 人寫的說明，跟程式放在同一個儲存庫 |
| `data-help="<主題>"` + 事件委派 | 沒有對應 | 頁面上就地打開說明 |
| `TOPICS` 與總覽 | Swagger UI 的端點分組 | 依建議順序瀏覽 |
| 🛠 API 紀錄 | Swagger UI 的 Try it out | 看實際的請求與回應 |
| `?help=<主題>` | `/swagger-ui.html` 可直接連結 | 從外部連進特定說明 |
| `Site.renderMarkdown` | springdoc 從註解與型別產生文件 | 文件的呈現方式 |

## 面試重點

- **說明跟著程式走**：每個功能在同一個 commit 裡附上說明，引用的程式片段要和原始碼一致。說明放在儲存庫裡用 Markdown 寫，審查時可以和程式一起看差異。
- **事件委派的好處**：抽屜、彈窗的內容會重畫，按鈕一直被換掉。把監聽放在 document 上，新產生的「？」不用重新綁定。
- **Markdown 轉 HTML 的風險**：marked 不會過濾 HTML，所以只渲染自己儲存庫裡的 `explain/*.md`，不渲染使用者輸入。`?help=` 也只接受登記過的主題。使用者資料一律經 `UI.esc()` 跳脫後才放進畫面。
- **延遲載入**：mermaid 檔案不小，第一次打開含圖的說明才載入，沒點「？」的人不用下載。
- **可追問**：「為什麼不用 Swagger 就好？」Swagger 回答「怎麼呼叫」，回答不了「遊客頻率限制為什麼要排在驗證輸入之前」這種設計問題。meal-draw 也是兩種都有：Swagger UI 之外，另有 `docs/design/` 的設計文件。
