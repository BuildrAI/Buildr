# Buildr

[中文](README.md) · English · [Download the desktop preview](https://github.com/BuildrAI/Buildr/releases) · [Get started](#get-started) · [Documentation](docs/README.md)

**Buildr is an Agent Development Environment (ADE) designed for work across domains.**

Work with agents on a task and shape how they handle the next one. Give them project context, set limits on what they can do, and review the changes yourself. Keep project notes, decisions, and verification steps alongside the work so the next task can build on them.

## One set of release notes, two ways to work

> Check the release notes against the code and tests. Correct any inaccurate claims and list the features we haven't verified yet. Don't publish anything.

**Want to review each step?** In a direct conversation, ask the agent to find the implementation and tests behind each claim. For example, does building an installer mean it was tested on a physical device? Inspect the test records, choose the wording, and review the diff.

**Prefer to delegate the whole job?** Give the assistant your goal. If your code and documentation live in separate workspaces, the assistant can assign the investigation and the edits to their respective workspaces and bring the results back to you. Open any task under the goal to see the conversation behind a conclusion. You decide whether to publish.

## Why different workbenches?

When developing software, you need to see which service implements a feature, which files changed, and which tests passed. When coordinating several projects, you need to see how each goal is progressing and where someone needs your decision. Buildr aims to give people in each domain a workbench built around the things they work on.

The current focus is **software development and assistant-led coordination**. Buildr Development connects projects, services, and repositories. [Buildr Agent Bot](projects/product/knowledge/docs/flows/development-bot-handoff.md) lets you follow multiple goals through one assistant. We're still refining the assistant. Dedicated workbenches for other domains are not yet available.

In either workflow, files stay in their original directories. Edit them directly, write down recurring constraints as rules, or turn a checklist into a [skill](projects/product/knowledge/docs/architecture/buildr-skill-system.md). Next time you prepare release notes, your agent can use that checklist to tell “built” from “tested” and “released.”

## Get started

The desktop preview is available for **macOS** only. A standalone **Windows** app has not been released yet. On Windows, [install the CLI and launcher](projects/product/services/buildr/docs/cli-reference.md#首次使用) to use Buildr Web in your browser.

### macOS desktop preview

Choose the installer for your Mac on [GitHub Releases](https://github.com/BuildrAI/Buildr/releases). You'll need macOS 13.5 or later. Node.js and npm are bundled.

| Mac | Installer suffix | Checksum file |
| --- | --- | --- |
| Apple silicon | `-arm64.dmg` | `SHA256SUMS` |
| Intel | `-x64.dmg` | `SHA256SUMS-x64` |

Launch and update flows for the first Intel preview (0.1.1) have not been verified on Intel hardware. Try it in a noncritical environment first.

Verify the DMG against the checksum file from the same release. Preview builds are ad hoc signed and not notarized by Apple. If macOS can't verify the developer, follow [Apple's instructions](https://support.apple.com/en-us/102445) only if you trust the source. Stop if the file is reported as damaged or blocked by device policy.

1. Open the DMG, drag Buildr into Applications, eject the disk image, and launch Buildr.
2. Connect an agent in Settings. Initial downloads and sign-in require internet access.
3. Choose a working directory and start a direct conversation. Try: “Read this directory and show me where to start and how to verify the project. Cite the files you used. Don't change anything yet.”

### Update the desktop app

On versions with in-app updates, choose **Buildr → 检查更新…** (Check for Updates). Save your work and finish running tasks before choosing **立即更新** (Update Now). Buildr verifies the download and restarts. macOS may ask for approval again. ZIP files are for the updater only.

For manual upgrades, including the first upgrade from 0.1.0, save your work and finish running tasks. Choose **Buildr → 退出并准备更新** (Quit and Prepare for Update) and wait for shutdown before replacing the app. ⌘Q leaves the background service running. If the menu item is missing, restart your Mac without reopening windows and replace Buildr before launching it. Updates preserve standalone app data and do not import development or CLI accounts.

### Other ways to use Buildr

- Prefer a terminal or browser? See [CLI and launcher setup](projects/product/services/buildr/docs/cli-reference.md#首次使用) (macOS / Windows) and the [workspace guide](projects/product/knowledge/docs/guides/getting-started.md).
- Buildr runs locally. You can share files through Git, but local records such as tasks do not sync automatically across devices. See [known limitations](projects/product/services/buildr/docs/known-limitations.md).

## Develop Buildr with Buildr

**This repository is a self-bootstrapping workspace.** Buildr uses itself to organize product materials, working methods, and development work. `projects/product/` holds product knowledge, designs, and specifications and links to the actual implementations. Explore this real example to see how Buildr supports everyday development.

To contribute, open the repository root in your agent tool and ask:

> I want to contribute to Buildr development. Please read the repository rules and product development documentation, then prepare the development environment.

This is an existing workspace and does not need to be initialized again. Use the repository's `projects/product/buildr` entry point for development. Continue with [product development](projects/product/README.md) for the implementation structure, environment setup, and checks, and see the [contributing guide](CONTRIBUTING.md) for how to contribute.

[Issues](https://github.com/BuildrAI/Buildr/issues) · [Security reporting](SECURITY.md) · [MIT License](LICENSE)
