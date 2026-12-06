# SEMI 托管运营工作台 · 互动演示

在线体验：https://lily-880.github.io/semi-ops-demo/

一个替 TikTok Shop 托管运营打下手的练习项目（傅公羽，应聘 TikTok Shop 商家托管 AI 应用实习）。网页在浏览器里用 Pyodide 运行项目原本的 Python 代码和模拟数据：可以不用大模型直接跑，也可以填自己的 DeepSeek API key 一步一步跑。走完 8 个模块、拍完板以后，模拟一周看成交额和利润，再拿结果复盘、改规则，用第二周对比新老规则。key 只在浏览器里用、只发给 api.deepseek.com，不保存。

所有店铺、商品、博主、工厂都是虚构的；不连接任何真实店铺，任何动作都不会被执行。代码由 Claude 辅助编写。

文件：`index.html`（页面）、`engine.js`（后台运行 Python）、`bundle.json`（项目代码和模拟数据）、`pyodide/`（浏览器里的 Python 运行环境，Pyodide 0.27.2，MPL-2.0）。
