# Buildr

[中文](README.md) · English · [Download the desktop preview](https://github.com/BuildrAI/Buildr/releases) · [Get started](#get-started) · [Documentation](docs/README.md)

**Buildr is an Agent Development Environment (ADE) designed for work across domains.**

**Different kinds of work need different workbenches.** Developers review code changes and run tests. Writers need to check a draft against their sources. Video creators need a timeline to fine-tune picture and sound. Even when you work with the same agent, the tools you need to edit and judge the result change with the medium.

## One video podcast, three workbenches

Imagine you run a video podcast. You maintain the show's website and turn each interview into an article and a short video. Here's how we envision each workbench:

- **Software development: add chapter navigation to the player.** You and the agent locate the player component in the repository. You review the diff, run the tests, then click a chapter title to check that playback starts in the right place.
- **Writing: turn the interview into a profile.** The editor shows the timestamped transcript beside your draft. The agent picks out quotes. You check each one in context, rearrange paragraphs, and refine the pacing.
- **Video editing: cut a one-minute trailer.** The agent marks highlights in the footage. You trim clips on the timeline, sync captions with speech, and play back the ending to make sure the last sentence isn't cut off.

## What you can do today

Buildr currently focuses on **software development**. Buildr Development connects projects, services, and repositories. Work directly with an agent to discuss an implementation, review file changes, and check test results. Or delegate work to [Buildr Agent Bot](projects/product/knowledge/docs/flows/development-bot-handoff.md) and follow several tasks through one assistant. Turn recurring checks into a [skill](projects/product/knowledge/docs/architecture/buildr-skill-system.md) for the next task.

We're still refining the assistant. The writing and video editing workbenches above are concepts, not released features.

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
