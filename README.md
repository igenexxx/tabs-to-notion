# 🚀 Tabs & Groups JSON Exporter (with AI Tab Manager)

A powerful, modern Chrome Extension (Manifest V3) designed to export, manage, and restore open browser tabs and tab groups as structured JSON, grouped by domain with complete metadata timestamps. Features an embedded **AI Tab Manager** powered by Chrome's built-in **Gemini Nano Prompt API** with offline fallback support.

---

## ✨ Features

- 📁 **Domain-Grouped JSON Export**: Automatically groups open tabs by their hostname/domain. Includes full tab metadata (`title`, `url`, `group` info, `pinned`, `active`) and timestamp metadata (`createdAt`, `updatedAt`, `lastAccessedAt`).
- ⚡ **One-Click Export & Copy**: Download formatted `.json` files or copy the structured payload directly to your clipboard.
- 🔄 **Full Tab & Group Restoration**: Import any previously saved JSON file to instantly reconstruct tabs and Chrome Tab Groups (retaining group titles, custom color coding, and collapsed state) in either a **New Window** or the **Current Window**.
- 🤖 **Background AI Tab Manager (Gemini Nano)**: Runs directly within the Service Worker using Chrome's experimental On-Device Prompt API (`globalThis.LanguageModel`).
  - **Auto-Group by Domain**: Automatically creates color-coded Chrome Tab Groups based on site domains.
  - **Close Duplicates**: Detects identical URLs across windows and cleans them up in one click.
  - **Status Summarizer**: Generates natural language summaries of active session state.
  - **Smart Filtering**: Filters open tabs using natural language prompts.
  - **Offline Fallback**: Seamless fallback engine when Gemini Nano is unavailable.
- 🎨 **Sleek Modern UI**: Built with a Catppuccin Mocha-inspired dark design system, live summary counters (Tabs, Domains, Groups), collapsible domain cards, quick action chips, and modal dialogs.
- 🔒 **Privacy-First & Secure**: Runs 100% locally in your browser with zero remote servers, zero external API key requirements, and zero analytics tracking.

---

## 🛠️ Architecture & Tech Stack

- **Manifest**: V3 compliant (`manifest.json`)
- **Background Worker**: `background.js` (tracks tab timestamps via `chrome.storage.local`, processes AI prompt execution asynchronously without blocking UI)
- **Frontend / Popup UI**: Modular HTML5, CSS custom properties design tokens (`popup.css`), and lightweight asynchronous JavaScript (`popup.js`)
- **Chrome APIs Used**:
  - `chrome.tabs` (query, create, remove, update, group)
  - `chrome.tabGroups` (query, update)
  - `chrome.storage.local` (persistent tab creation/update timestamp metadata tracking)

---

## 📥 Installation

1. **Clone or Download Repository**:
   ```bash
   git clone https://github.com/igenexxx/tabs-to-notion.git
   cd tabs-to-notion
   ```

2. **Initialize ML Runtime & Models**:
   - Using [Task](https://taskfile.dev/) (recommended — installs dependencies, bundles `offscreen/offscreen.bundle.js` + `vendor/ort/`, downloads ONNX models from Hugging Face Hub into `models/`, and runs tests):
     ```bash
     task initialize
     ```
     *(Optional: run `SKIP_MODELS=1 task initialize` to skip downloading weights locally and fetch them on demand in the popup via **📦 Models**.)*
   - Without `task`:
     ```bash
     npm install && npm run build:ml && npm run download:models
     ```

3. **Open Chrome Extension Manager**:
   - Open Google Chrome and navigate to `chrome://extensions/`.
   - Enable **Developer mode** using the toggle switch in the top-right corner.

4. **Load Unpacked Extension**:
   - Click the **Load unpacked** button in the top-left corner.
   - Select the `tabs-to-notion` project directory.
   - The extension **Tabs & Groups JSON Exporter** is now installed and ready!

---

## 💡 Usage Guide

### 1. Exporting Tabs & Groups
1. Click the extension icon in the Chrome toolbar.
2. Select your desired scope: **All Windows** or **Current Window**.
3. Use the search bar to filter tabs or domain cards in real time.
4. Click **Download** to save `chrome-tabs-export-YYYY-MM-DD.json` or **Copy** to copy JSON to clipboard.

### 2. Restoring Tabs & Groups
1. Click the **Restore** button in the popup header.
2. Choose a saved `.json` file from your device.
3. Select your restoration target (**New Window** or **Current Window**).
4. Click **Start Restore**. The extension will open the tabs and reconstruct all saved tab groups with their original titles and color themes.

### 3. Using the AI Tab Manager
- Type prompts in the AI input field or click one of the quick command chips:
  - `🪄 Group tabs by domain`
  - `🧹 Close duplicate tabs`
  - `📊 Status summary`
- The background service worker executes the requested tab operations and provides immediate feedback.

---

## 📄 JSON Data Structure Specification

When exporting, tabs are structured in the following JSON format:

```json
{
  "exportedAt": "2026-08-06T10:44:31.000Z",
  "totalDomains": 2,
  "totalTabs": 3,
  "totalGroups": 1,
  "domains": {
    "github.com": [
      {
        "id": 1024,
        "title": "GitHub: Let's build from here",
        "url": "https://github.com/",
        "group": {
          "id": 5,
          "title": "Development",
          "color": "blue",
          "collapsed": false
        },
        "createdAt": "2026-08-06T09:00:00.000Z",
        "updatedAt": "2026-08-06T10:15:00.000Z",
        "lastAccessedAt": "2026-08-06T10:40:00.000Z",
        "pinned": false,
        "active": true
      }
    ],
    "google.com": [
      {
        "id": 1025,
        "title": "Google",
        "url": "https://www.google.com/",
        "group": null,
        "createdAt": "2026-08-06T08:30:00.000Z",
        "updatedAt": "2026-08-06T08:30:00.000Z",
        "lastAccessedAt": "2026-08-06T10:10:00.000Z",
        "pinned": false,
        "active": false
      }
    ]
  }
}
```

---

## 🎨 Icon Generator

The extension includes a standalone script to generate crisp PNG icons without external runtime dependencies:

```bash
node generate_icons.js
```

This outputs `icon-16.png`, `icon-48.png`, and `icon-128.png` in the `icons/` directory.

---

## 📜 License

Distributed under the [MIT License](LICENSE).
