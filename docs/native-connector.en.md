# Install the optional Chrome connector

Use the connector for ChatGPT account sign-in or to reopen a file from Shizhen's Recent saves list. Standard downloads and API-key analysis work in Chrome on their own. The connector supports Google Chrome on macOS and Windows.

1. Install [Node.js 24 or later](https://nodejs.org/en/download) and check the version with `node --version`.
2. For v1.14.2, download the [matching source ZIP](https://github.com/CuiYuYuan1/shizhen/archive/refs/tags/v1.14.2.zip). The original standalone connector ZIP for this release is missing runtime files, so its registration check can pass even though the hosts exit at startup. Extract the source into a folder you plan to keep and open a terminal in the directory containing `scripts/`. For v1.14.1, use its source archive too. Its installer predates `--check`. For other versions, use the package listed in the [release notes](https://github.com/CuiYuYuan1/shizhen/releases).
3. Open `chrome://extensions`, enable Developer mode, and copy Shizhen's 32-letter extension ID. Replace `YOUR_EXTENSION_ID` in both commands.

```sh
node scripts/install-native.mjs --extension-id YOUR_EXTENSION_ID
node scripts/install-native.mjs --check --extension-id YOUR_EXTENSION_ID
```

The first command registers both connectors for your OS user. The second checks the registration, extension ID, and launcher files without changing them. Neither needs administrator privileges or an npm install. To test the connection in Chrome, open the prompt workbench, select the ChatGPT account tab, and use the connection check. If sign-in reports an ineligible account, check the account's plan or use an API key.

Add `--chatgpt` to both commands for account sign-in only, or `--publisher` for local file access only. Each connector registration allows one extension ID. Moving the folder, changing Node installations, or switching extension IDs calls for registering again. On Windows, if the launcher is locked, close the workbench or exit Chrome and retry.

To remove the registration, run `node scripts/install-native.mjs --uninstall --extension-id YOUR_EXTENSION_ID`. Disconnect the ChatGPT account in the workbench first if you also want to remove its authorization. Downloaded media remains under your control. [Privacy details](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)
