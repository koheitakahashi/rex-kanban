# rex-kanban

1 プロジェクト = 1 Rex Session の運用に合わせて、**現在開いている Rex Session 内のタブ（Window）一覧**を把握・操作するための看板（TUI）とサイドバー拡張です。

## 主な機能

- **Session 内タブ単位の 4 列看板 (`ctrl+alt+cmd+k` / `cmd+e k`)**：現在の Rex Session 内にある全タブ（Window）を `RUNNING`、`NEEDS YOU`、`DONE`、`IDLE` に自動分類
- **タブ一覧サイドバー (`ctrl+alt+cmd+s` / `cmd+e s`)**：マネージャータブ等に据え置き配置でき、他タブ切替時のリフローなし。別タブから `cmd+e s` を押すとサイドバーがあるタブへ即戻り、同じタブで押すと開閉します（クリック・`Enter`・`1`〜`9` で対象タブへフォーカス移動、`b` で 4 列看板へ切替可能。`sticky_sidebar = true` で追従モードも選択可）
- **複数ペイン展開 (`e` / `Space` / `E`)**：ペイン分割されたタブはアコーディオン展開してペイン単位の稼働状況確認・ジャンプ・個別クローズが可能
- **リアルタイム更新**：`rex events -s <session> --json` を購読して現在セッション内の状態変化を即反映
- **タブ削除（手動 1 キー確認 / 自動削除の切替対応）**：
  - デフォルトは安全な手動モード：タブ行で `d` → 1 キー確認でタブを閉じる（`D` で `DONE` タブを一括削除）
  - `a` キーで自動削除モードを切替可能（`OFF` → `ON: 完了時` → `ON: プロセス終了時`）
  - `A` キーで特定タブだけ自動削除ピンを設定可能
  - 自動削除前はカウントダウンを表示し、`c` キーでキャンセル可能（`rex-kanban` 自身が開いているタブは自動削除対象外）

## セットアップ

```sh
npm install
npm run build
```

`~/.config/rex/init.lua`:

```lua
local ok_kanban, rex_kanban = pcall(require, "rex_kanban")
if ok_kanban and type(rex_kanban) == "table" and type(rex_kanban.setup) == "function" then
  rex_kanban.setup({
    bin = (os.getenv("HOME") or "") .. "/ghq/github.com/koheitakahashi/rex-kanban/bin/rex-kanban",
    key = "ctrl+alt+cmd+k",
    split_key = "ctrl+alt+cmd+shift+k",
    sidebar_key = "ctrl+alt+cmd+s",
    mode = "float",
    theme = "dark",
  })
end
```

## キー操作

| キー | 動作 |
| --- | --- |
| `h` `j` `k` `l` / 矢印 | カラムとタブ（および展開中ペイン）の移動 |
| `Tab` / `Shift+Tab` | カードのある次のカラムへ移動 |
| `Enter` / クリック（サイドバー）・ダブルクリック（看板） | 選択タブ（またはペイン）へフォーカス移動 |
| `1`〜`9`（サイドバー） | 対応番号のタブへ即ジャンプ |
| `w` | 要対応 / 完了タブへ即ジャンプ |
| `p` | 詳細とライブ端末出力プレビューを開閉 |
| `e` / `Space` | 複数ペインを持つタブのペイン一覧を開閉 |
| `E` | 全タブのペイン一覧を一括開閉 |
| `d` / `x` | 選択タブ（またはペイン）を閉じる（1 キー確認） |
| `D` | `DONE` 列のタブを一括削除（1 キー確認） |
| `a` | グローバル自動削除モード切替（OFF / 完了時 / 終了時） |
| `A` | 選択タブの自動削除ピン切替 |
| `c` | 進行中の自動削除カウントダウンをキャンセル |
| `n` | 現在のセッションに新規 Agent タブを作成 |
| `b` | 4 列看板 / サイドバー表示を切替 |
| `i` | `IDLE` 列の表示切替 |
| `v` | カード密度切替（標準 / コンパクト） |
| `/` | タブ名、場所、エージェントでフィルタ |
| `?` | ヘルプ表示 |
| `q` / `Esc` | 終了 |
