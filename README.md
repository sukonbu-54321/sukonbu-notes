# 🦊 すこんぶの知識ノート (Sukonbu Notes)

日々の学び・アイデア・目標・作業時間を一元管理できる、Firebase連携のナレッジ＆学習管理Webアプリケーションです。

> [!TIP]
> ### 🚀 拡張版「AI Life-OS」のご案内
> 本アプリの学習・ナレッジ管理をさらに発展させ、**ライフログ・習慣・タスク全体をAIと統合管理できる拡張版として「AI Life-OS」** を展開しています。  
> ノートや目標管理にとどまらず、日々の行動記録・習慣トラッキング・タスク最適化をAIとシームレスに連携させたい方は、ぜひあわせてご覧ください！
>
> - 🌐 **Webアプリ**: https://d1ypxbw5rwfpjl.cloudfront.net/
> - 💻 **GitHubリポジトリ**: https://github.com/sukonbu-54321/AI-Life-os

---

## ✨ 主な機能

- **📋 マルチフォーマット対応ノート管理**
  - **テキスト・画像・外部リンク**の3形式で知識やメモをすばやく保存
  - 類似ノートの自動検知（一致率80%以上）およびワンクリック統合機能
  - クライアントサイドでの画像自動リサイズ・圧縮保存
  - キーワード検索、タグ絞り込み、重要（⭐）フィルター、並び替えに対応
- **🎯 目標トラッカー**
  - 目標ごとの期日設定とサブタスク（「、」区切り）の細分化・進捗率の可視化
- **⏱️ ポモドーロタイマー**
  - 標準（25分/5分）・集中（50分/10分）・クイック（15分/3分）プリセットおよびカスタム時間設定
  - フェーズ切り替え時のサウンド通知機能
- **⏰ リマインダー通知**
  - ノート単位での日時通知（1回のみ／毎日／曜日指定）とブラウザ通知・アラーム再生
- **☁️ クラウド同期 & オフライン対応**
  - **Firebase Authentication / Realtime Database** によるマルチデバイス同期と、`LocalStorage` を併用した高速・安全なデータ保持

---

## 🛠️ 使用技術

| カテゴリ | 技術スタック |
| :--- | :--- |
| **フロントエンド** | HTML5, CSS3, Vanilla JavaScript (ES Modules) |
| **バックエンド / BaaS** | Firebase Authentication, Firebase Realtime Database |
| **ホスティング** | Firebase Hosting |
| **セキュリティ** | XSS対策エスケープ処理、URL/画像スキーム検証、UID単位のDBセキュリティルール |

---

## 📁 ディレクトリ構成

```text
sukonbu-notes/
├── public/
│   ├── index.html          # メインUI（認証画面・ダッシュボード・各機能タブ）
│   ├── style.css           # スタイルシート（ダークテーマ・レスポンシブ対応）
│   ├── script.js           # アプリケーションロジック・Firebase連携
│   ├── config.js           # Firebase設定ファイル
│   ├── alarm.mp3           # リマインダー通知音
│   ├── work_end.mp3        # タイマー終了通知音
│   └── 404.html            # エラーページ
├── database.rules.json     # Firebase Realtime Database セキュリティルール
├── firebase.json           # Firebase Hosting / Database 設定
└── .firebaserc             # Firebase プロジェクト設定
```

---

## 🚀 セットアップ・デプロイ

1. **リポジトリのクローン**
   ```bash
   git clone https://github.com/sukonbu-54321/sukonbu-notes.git
   cd sukonbu-notes
   ```

2. **Firebaseの設定**
   `public/config.js` にご自身の Firebase プロジェクトの設定値（`firebaseConfig`）を記述します。

3. **ローカル起動 / デプロイ**
   ```bash
   # ローカルで確認する場合
   firebase serve

   # Firebase Hosting へデプロイする場合
   firebase deploy
   ```
