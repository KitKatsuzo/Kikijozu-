# ききじょうず道場 公開手順（Gemini 版）

スマホのブラウザから、アカウントなしで誰でも遊べるようにするための手順です。
全部で20〜30分くらいです。

## 全体の仕組み

```
友達のスマホ ──▶ GitHub Pages（index.html）──▶ Cloudflare Worker（worker.js）──▶ Gemini API
                                                    └ APIキーはここだけに保存
```

- `index.html`：ゲーム本体。GitHub Pages に置く
- `worker.js`：AIへの中継役。Cloudflare に置く。APIキーはここにだけ入れるので、ページを見た人には見えない

### 混み合ったとき・回数制限のとき

エラーにならないよう、2段階で自動でやり直します。

1. **Worker**：Gemini から「混んでいる」「回数オーバー」と返ってきたら、1秒→2.5秒→5秒と待ってやり直す。それでもだめなら、別のモデル（gemini-3.1-flash-lite → gemini-3.8-flash）に切り替えて試す
2. **ページ**：それでも失敗したら、2秒→5秒→10秒待って、最初からもう一度頼む

遊んでいる人には「…」が少し長く出るだけで、エラー表示は出ません。
ただし、**無料枠の1日の回数を使い切ったときは、どのモデルでも返事が来なくなります**（下の「料金と回数」を参照）。

---

## 1. Gemini の APIキーを作る（無料）

1. https://aistudio.google.com を開いて、Google アカウントでログイン
2. 左のメニューの「Get API key」→「Create API key」
3. 表示されたキー（`AIza...` で始まる）をコピーしておく

> APIキーは人に見せない・どこにも貼らない。次の Cloudflare の画面にだけ入れます。

## 2. Cloudflare に Worker を作る

1. https://dash.cloudflare.com でアカウントを作る（無料）
2. 左のメニュー「Workers & Pages」→「Create」→「Create Worker」
3. 名前を `kikijozu-api` にして「Deploy」
4. 「Edit code」を押し、最初から入っているコードを全部消して、`worker.js` の中身を全部貼り付けて「Deploy」
5. Worker の画面に戻り、「Settings」→「Variables and Secrets」→「Add」で次の2つを追加して保存
   | 種類 | 名前 | 値 |
   |---|---|---|
   | Secret | `GEMINI_API_KEY` | 1でコピーした `AIza...` |
   | Text | `ALLOWED_ORIGIN` | `https://kitkatsuzo.github.io` |
6. Worker の URL をメモする。`https://kikijozu-api.〇〇〇.workers.dev` の形

## 3. ページに Worker の URL を入れる

`index.html` をメモ帳などで開き、`API_URL` と書かれた行を、2-6 の URL に書き換えて保存します。

```js
const API_URL='https://kikijozu-api.YOUR-SUBDOMAIN.workers.dev';
```
↓
```js
const API_URL='https://kikijozu-api.〇〇〇.workers.dev';
```

## 4. GitHub Pages で公開する

1. GitHub（KitKatsuzo のアカウント）で新しいリポジトリを作る。名前は `kikijozu`、Public
2. 「Add file」→「Upload files」で `index.html` をアップロードして「Commit changes」
3. 「Settings」→「Pages」→ Branch を `main`、フォルダを `/ (root)` にして「Save」
4. 1〜2分待つと `https://kitkatsuzo.github.io/kikijozu/` で開けるようになる

このURLを友達に送れば完了です。

---

## 料金と回数

- **無料枠で動きます**。支払い方法の登録は不要です
- 無料枠には「1分あたり」「1日あたり」の回数の上限があります。上限は AI Studio の画面で確認できます。1日の回数は **日本時間の17時ごろ**（アメリカ西海岸の0時）にリセットされます
- 1プレイで AI を20回前後呼ぶので、友達数人で遊ぶくらいなら無料枠で足りる見込みです
- **無料枠では、送った会話が Google のサービス改善に使われる**ことがあります。気になる場合や、回数が足りなくなった場合は、AI Studio で支払い方法を登録すると有料枠（使った分だけ）に切り替わり、上限も大きく上がります

## 使うモデルを変えたいとき（任意）

Worker の「Variables and Secrets」に Text で追加します。

| 名前 | 役割 | 初期値 |
|---|---|---|
| `MODEL_FAST` | 会話・ヒント | `gemini-3.5-flash-lite` |
| `MODEL_SMART` | 採点 | `gemini-3.8-flash` |

Claude に戻したいときは、`PROVIDER` を `anthropic`、Secret の `ANTHROPIC_API_KEY` を追加すれば切り替わります。

## 1日の上限回数を付けたくなったら（任意）

1. Cloudflare の「Storage & Databases」→「KV」→「Create」で `kikijozu-limit` を作る
2. Worker の「Settings」→「Bindings」→「Add」→「KV namespace」で、名前を `LIMIT_KV`、さっきの KV を選んで保存
3. 「Variables and Secrets」に Text で `DAILY_LIMIT`（例：`300`）を追加

## うまく動かないとき

| 画面に出ること | 確認すること |
|---|---|
| 「AIの相手役の設定がまだ終わっていません」 | 3の `API_URL` を書き換えたか |
| 「返事を受け取れませんでした」（しばらく待ったあとに出る） | `GEMINI_API_KEY` が正しいか。`ALLOWED_ORIGIN` が `https://kitkatsuzo.github.io`（最後に `/` なし）か。無料枠の1日の回数を使い切っていないか |
| マイクのボタンが出ない | そのブラウザが音声入力に対応していない。iPhone は Safari、Android は Chrome がおすすめ |

Worker のエラーの中身は、Cloudflare の Worker の画面「Logs」で見られます（どのモデルで何のエラーが出たかが記録されます）。
