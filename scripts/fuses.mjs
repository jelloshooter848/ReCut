/**
 * electron-builder `afterPack` hook: flips Electron fuses in packaged builds (#184).
 *
 * Hardens the shipped Electron executable by disabling:
 *  - RunAsNode (prevents abusing the signed ReCut binary as an arbitrary Node interpreter)
 *  - EnableNodeOptionsEnvironmentVariable (ignores NODE_OPTIONS)
 *  - EnableNodeCliInspectArguments (ignores --inspect / --inspect-brk)
 *
 * Runs before code signing (macOS Developer ID / notarization runs after afterPack).
 */
import path from 'node:path';
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses';

export default async function afterPack(context) {
  const { electronPlatformName, appOutDir, packager } = context;
  let electronBinaryPath;
  if (electronPlatformName === 'darwin') {
    electronBinaryPath = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
  } else if (electronPlatformName === 'win32') {
    electronBinaryPath = path.join(appOutDir, `${packager.appInfo.productFilename}.exe`);
  } else {
    const execName = packager.executableName || packager.appInfo.productFilename.toLowerCase();
    electronBinaryPath = path.join(appOutDir, execName);
  }

  await flipFuses(electronBinaryPath, {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: electronPlatformName === 'darwin',
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
}
