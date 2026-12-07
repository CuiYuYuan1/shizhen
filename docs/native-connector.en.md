# Install the optional Chrome connector

Use the connector for ChatGPT account sign-in or to reopen a file from Shizhen's Recent saves list. Standard downloads and API-key analysis work in Chrome on their own. The connector supports Google Chrome on macOS and Windows.

1. Install [Node.js 24 or later](https://nodejs.org/en/download) and check the version with `node --version`.
2. For older releases such as v1.14.1, download the corresponding source archive and run the installer from its root. The old installer does not include the `--check` option. When the release includes a standalone connector, download `shizhen-connectors-VERSION.zip` for your extension version from [GitHub Releases](https://github.com/CuiYuYuan1/shizhen/releases). Extract it into a folder you plan to keep and open a terminal there. A source checkout also works.
3. Open `chrome://extensions`, enable Developer mode, and copy Shizhen's 32-letter extension ID. Replace `YOUR_EXTENSION_ID` in both commands.

```sh
node scripts/install-native.mjs --extension-id YOUR_EXTENSION_ID
node scripts/install-native.mjs --check --extension-id YOUR_EXTENSION_ID
```

The first command registers both connectors for your OS user. The second checks the registration, extension ID, and launcher files without changing them. Neither needs administrator privileges or an npm install. To test the connection in Chrome, open the prompt workbench, select the ChatGPT account tab, and use the connection check. If sign-in reports an ineligible account, check the account's plan or use an API key.

Add `--chatgpt` to both commands for account sign-in only, or `--publisher` for local file access only. Each connector registration allows one extension ID. Moving the folder, changing Node installations, or switching extension IDs calls for registering again. On Windows, if the launcher is locked, close the workbench or exit Chrome and retry.

To remove the registration, run `node scripts/install-native.mjs --uninstall --extension-id YOUR_EXTENSION_ID`. Disconnect the ChatGPT account in the workbench first if you also want to remove its authorization. Downloaded media remains under your control. [Privacy details](https://github.com/CuiYuYuan1/shizhen/blob/main/PRIVACY.md)
