// The release contract spans the desktop updater and the workspace publisher.
// Exercise their own suites without installing Electron or contacting GitHub.
import '../../../buildr-desktop/test/feed.test.ts';
import '../../../buildr-desktop/test/macos.test.ts';
import '../../../../../../skills/buildr-release/scripts/desktop-release.test.ts';
import '../../../buildr-desktop/test/platform.test.ts';
import '../../../buildr-desktop/test/runtime.test.ts';
