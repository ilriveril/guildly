import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { User } from '@prisma/client';
import { type MemberDTO } from '@guildly/shared';
import type { AppContext } from '../context';
import { HttpError } from '../http/auth';

const IMAGE_EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

async function saveUserImageAsset(
  ctx: AppContext,
  params: {
    kind: 'avatar' | 'banner';
    userId: string;
    currentUrl: string | null | undefined;
    dataBase64: string;
    mimeType: string;
    presenceStatus?: MemberDTO['status'];
  },
): Promise<{
  url: string;
  updatedUser: User;
  memberDto: MemberDTO | null;
}> {
  const isBanner = params.kind === 'banner';
  const label = isBanner ? 'Profile banner' : 'Profile picture';
  const buffer = Buffer.from(params.dataBase64, 'base64');
  if (buffer.byteLength === 0) {
    throw new HttpError(400, `${label} file cannot be empty`);
  }
  const limits = await ctx.guild.getLimits();
  const maxMb = isBanner ? limits.maxBannerMb : limits.maxAvatarMb;
  if (buffer.byteLength > maxMb * 1024 * 1024) {
    throw new HttpError(413, `${label} exceeds the ${maxMb} MB limit`);
  }

  const ext = IMAGE_EXT_BY_MIME[params.mimeType];
  if (!ext) {
    throw new HttpError(400, `Unsupported ${label.toLowerCase()} media type`);
  }

  const folder = isBanner ? 'banners' : 'avatars';
  const urlPrefix = `/api/uploads/${folder}/`;
  const storageKey = `${randomUUID()}${ext}`;
  const assetDir = path.join(ctx.config.uploadDir, folder);
  await mkdir(assetDir, { recursive: true });
  await writeFile(path.join(assetDir, storageKey), buffer);

  const oldAsset = params.currentUrl?.replace(urlPrefix, '');
  if (oldAsset && !oldAsset.includes('/') && !oldAsset.includes('\\')) {
    await unlink(path.join(assetDir, path.basename(oldAsset))).catch(() => undefined);
  }

  const url = `${urlPrefix}${storageKey}`;
  const updatedUser = await ctx.prisma.user.update({
    where: { id: params.userId },
    data: isBanner ? { bannerUrl: url } : { avatarUrl: url },
  });

  const memberDto = await ctx.guild.getMemberDTO(params.userId);
  if (memberDto) {
    await ctx.bus.publish({
      op: 'MEMBER_UPDATE',
      d: {
        member: params.presenceStatus ? { ...memberDto, status: params.presenceStatus } : memberDto,
      },
      audience: { type: 'all' },
    });
  }

  return { url, updatedUser, memberDto };
}

/**
 * Validates, stores, and links a new avatar image for a user or bot, removing
 * any previous locally stored avatar and broadcasting `MEMBER_UPDATE`.
 */
export async function saveUserAvatar(
  ctx: AppContext,
  params: {
    userId: string;
    currentAvatarUrl: string | null | undefined;
    dataBase64: string;
    mimeType: string;
    presenceStatus?: MemberDTO['status'];
  },
): Promise<{
  avatarUrl: string;
  updatedUser: User;
  memberDto: MemberDTO | null;
}> {
  const { url, updatedUser, memberDto } = await saveUserImageAsset(ctx, {
    kind: 'avatar',
    userId: params.userId,
    currentUrl: params.currentAvatarUrl,
    dataBase64: params.dataBase64,
    mimeType: params.mimeType,
    presenceStatus: params.presenceStatus,
  });
  return { avatarUrl: url, updatedUser, memberDto };
}

/**
 * Validates, stores, and links a new profile banner image for a user or bot, removing
 * any previous locally stored banner and broadcasting `MEMBER_UPDATE`.
 */
export async function saveUserBanner(
  ctx: AppContext,
  params: {
    userId: string;
    currentBannerUrl: string | null | undefined;
    dataBase64: string;
    mimeType: string;
    presenceStatus?: MemberDTO['status'];
  },
): Promise<{
  bannerUrl: string;
  updatedUser: User;
  memberDto: MemberDTO | null;
}> {
  const { url, updatedUser, memberDto } = await saveUserImageAsset(ctx, {
    kind: 'banner',
    userId: params.userId,
    currentUrl: params.currentBannerUrl,
    dataBase64: params.dataBase64,
    mimeType: params.mimeType,
    presenceStatus: params.presenceStatus,
  });
  return { bannerUrl: url, updatedUser, memberDto };
}
