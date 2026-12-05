import React from 'react';
import { IconBrandGoogleDrive, IconBrandOnedrive, IconBrandDropbox, IconWorld, IconNetwork, IconFolder, IconDatabaseExport } from '@tabler/icons-react';

const BY_BACKEND = { drive: IconBrandGoogleDrive, onedrive: IconBrandOnedrive, dropbox: IconBrandDropbox, webdav: IconWorld, smb: IconNetwork };
export const glyphOf = target => (target?.kind === 'local' ? IconFolder : target?.kind === 'rclone' ? BY_BACKEND[target.backend] || IconDatabaseExport : IconDatabaseExport);
export function StorageGlyph({ target, size = 44, stroke = 1.5 }) {
  const Icon = glyphOf(target);
  return <Icon size={size} stroke={stroke} aria-hidden="true" />;
}
