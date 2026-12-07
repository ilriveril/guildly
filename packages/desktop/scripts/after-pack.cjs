const fs = require('node:fs');
const path = require('node:path');

/**
 * Patches the Windows executable icon and version metadata using pure-JS resedit
 * when `win.signAndEditExecutable` is disabled in electron-builder.
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') {
    return;
  }

  const productFilename = context.packager.appInfo.productFilename;
  const exePath = path.join(context.appOutDir, `${productFilename}.exe`);
  const icoPath = path.resolve(__dirname, '..', 'build', 'icon.ico');

  if (!fs.existsSync(exePath)) {
    throw new Error(`[after-pack] Packaged executable not found: ${exePath}`);
  }
  if (!fs.existsSync(icoPath)) {
    throw new Error(`[after-pack] Desktop icon not found: ${icoPath}`);
  }

  const rawResEdit = require('resedit');
  const ResEdit = rawResEdit.NtExecutable ? rawResEdit : rawResEdit.default;

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);
  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));

  const existingGroups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const iconGroupId = existingGroups[0]?.id ?? 1;
  const iconGroupLang = existingGroups[0]?.lang ?? 1033;

  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    iconGroupId,
    iconGroupLang,
    iconFile.icons.map((item) => item.data),
  );

  const versionInfos = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  if (versionInfos.length > 0) {
    const vi = versionInfos[0];
    const [maj = 1, min = 0, pat = 0, build = 0] = String(
      context.packager.appInfo.version || '1.0.0',
    )
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((n) => Number.parseInt(n, 10) || 0);

    const verLang = vi.lang ?? 1033;
    vi.setFileVersion(maj, min, pat, build, verLang);
    vi.setProductVersion(maj, min, pat, build, verLang);
    vi.setStringValues(
      { lang: 1033, codepage: 1200 },
      {
        ProductName: 'Guildly',
        FileDescription: 'Guildly Desktop',
        CompanyName: 'Guildly',
        LegalCopyright: 'Copyright © 2026 Guildly',
        OriginalFilename: `${productFilename}.exe`,
        InternalName: 'Guildly',
      },
    );
    vi.outputToResourceEntries(res.entries);
  }

  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`[after-pack] Patched icon & version metadata on ${exePath}`);
};
