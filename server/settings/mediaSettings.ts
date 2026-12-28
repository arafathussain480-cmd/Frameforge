import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../store.ts';

export type SubtitleStyle = 'word_highlight' | 'full_line';
export type SubtitleTextSize = 'small' | 'medium' | 'large';
export type LogoPosition = 'top_right' | 'top_left' | 'bottom_right' | 'bottom_left';
export type LogoSize = 'small' | 'medium' | 'large';

export interface SubtitleSettings {
  enabled: boolean;
  style: SubtitleStyle;
  textSize: SubtitleTextSize;
}

export interface ChannelLogoMetadata {
  filename: string;
  originalName: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  sizeBytes: number;
  sha256: string;
  uploadedAt: string;
}

export interface LogoSettings {
  enabled: boolean;
  position: LogoPosition;
  size: LogoSize;
  opacity: number; // 0.15 .. 1.0
  circularCrop?: boolean;
  logo: ChannelLogoMetadata | null;
}

export interface ChannelPolicySettings {
  madeForKids: boolean;
  realPeopleConsented: string[];
}

export interface ChannelMediaSettings {
  schemaVersion: 1;
  subtitles: SubtitleSettings;
  logo: LogoSettings;
  policy: ChannelPolicySettings;
  updatedAt: string;
}

export const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MB
export const DEFAULT_BRANDING_DIR = path.resolve(DATA_DIR, 'branding');
export const DEFAULT_MEDIA_SETTINGS_FILE = path.resolve(DATA_DIR, 'media-settings.json');

export function getDefaultMediaSettings(): ChannelMediaSettings {
  return {
    schemaVersion: 1,
    subtitles: {
      enabled: true,
      style: 'word_highlight',
      textSize: 'medium',
    },
    logo: {
      enabled: true,
      position: 'top_right',
      size: 'small',
      opacity: 0.75,
      circularCrop: false,
      logo: null,
    },
    policy: {
      madeForKids: false,
      realPeopleConsented: [],
    },
    updatedAt: new Date().toISOString(),
  };
}

export function detectImageFormatFromBytes(
  data: Buffer,
): { mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; ext: string } | null {
  if (data.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // WebP: "RIFF" ???? "WEBP"
  if (
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  return null;
}

export function sanitizeLogoOriginalName(raw: string | undefined): string {
  const cleaned = (raw ?? 'channel-logo.png').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return cleaned || 'channel-logo.png';
}

function clampOpacity(value: unknown, fallback = 0.75): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Number(Math.max(0.15, Math.min(1.0, n)).toFixed(2));
}

function normalizeSubtitleStyle(value: unknown, fallback: SubtitleStyle): SubtitleStyle {
  return value === 'full_line' || value === 'word_highlight' ? value : fallback;
}

function normalizeTextSize(value: unknown, fallback: SubtitleTextSize): SubtitleTextSize {
  return value === 'small' || value === 'medium' || value === 'large' ? value : fallback;
}

function normalizeLogoPosition(value: unknown, fallback: LogoPosition): LogoPosition {
  return value === 'top_right' ||
    value === 'top_left' ||
    value === 'bottom_right' ||
    value === 'bottom_left'
    ? value
    : fallback;
}

function normalizeLogoSize(value: unknown, fallback: LogoSize): LogoSize {
  return value === 'small' || value === 'medium' || value === 'large' ? value : fallback;
}

export class ChannelMediaSettingsStore {
  public readonly settingsFile: string;
  public readonly brandingDir: string;

  constructor(options?: { settingsFile?: string; brandingDir?: string }) {
    this.settingsFile = path.resolve(options?.settingsFile ?? DEFAULT_MEDIA_SETTINGS_FILE);
    this.brandingDir = path.resolve(options?.brandingDir ?? DEFAULT_BRANDING_DIR);
  }

  public load(): ChannelMediaSettings {
    const defaults = getDefaultMediaSettings();
    try {
      if (!fs.existsSync(this.settingsFile)) return defaults;
      const raw = JSON.parse(fs.readFileSync(this.settingsFile, 'utf-8')) as Partial<ChannelMediaSettings>;
      return {
        schemaVersion: 1,
        subtitles: {
          enabled:
            typeof raw.subtitles?.enabled === 'boolean'
              ? raw.subtitles.enabled
              : defaults.subtitles.enabled,
          style: normalizeSubtitleStyle(raw.subtitles?.style, defaults.subtitles.style),
          textSize: normalizeTextSize(raw.subtitles?.textSize, defaults.subtitles.textSize),
        },
        logo: {
          enabled:
            typeof raw.logo?.enabled === 'boolean' ? raw.logo.enabled : defaults.logo.enabled,
          position: normalizeLogoPosition(raw.logo?.position, defaults.logo.position),
          size: normalizeLogoSize(raw.logo?.size, defaults.logo.size),
          opacity: clampOpacity(raw.logo?.opacity, defaults.logo.opacity),
          circularCrop:
            typeof raw.logo?.circularCrop === 'boolean'
              ? raw.logo.circularCrop
              : defaults.logo.circularCrop,
          logo: raw.logo?.logo ?? null,
        },
        policy: {
          madeForKids:
            typeof raw.policy?.madeForKids === 'boolean'
              ? raw.policy.madeForKids
              : defaults.policy.madeForKids,
          realPeopleConsented: Array.isArray(raw.policy?.realPeopleConsented)
            ? raw.policy.realPeopleConsented
                .filter((x): x is string => typeof x === 'string')
                .map((x) => x.trim().slice(0, 80))
                .filter(Boolean)
                .slice(0, 100)
            : [],
        },
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : defaults.updatedAt,
      };
    } catch {
      return defaults;
    }
  }

  private save(next: ChannelMediaSettings): void {
    fs.mkdirSync(path.dirname(this.settingsFile), { recursive: true });
    const tmp = `${this.settingsFile}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf-8');
    fs.renameSync(tmp, this.settingsFile);
  }

  public update(patch: {
    subtitles?: Partial<SubtitleSettings>;
    logo?: Partial<Omit<LogoSettings, 'logo'>>;
    policy?: Partial<ChannelPolicySettings>;
  }): ChannelMediaSettings {
    const cur = this.load();
    const next: ChannelMediaSettings = {
      schemaVersion: 1,
      subtitles: {
        enabled:
          typeof patch.subtitles?.enabled === 'boolean'
            ? patch.subtitles.enabled
            : cur.subtitles.enabled,
        style: normalizeSubtitleStyle(patch.subtitles?.style, cur.subtitles.style),
        textSize: normalizeTextSize(patch.subtitles?.textSize, cur.subtitles.textSize),
      },
      logo: {
        enabled: typeof patch.logo?.enabled === 'boolean' ? patch.logo.enabled : cur.logo.enabled,
        position: normalizeLogoPosition(patch.logo?.position, cur.logo.position),
        size: normalizeLogoSize(patch.logo?.size, cur.logo.size),
        opacity:
          patch.logo?.opacity !== undefined ? clampOpacity(patch.logo.opacity, cur.logo.opacity) : cur.logo.opacity,
        circularCrop:
          typeof patch.logo?.circularCrop === 'boolean'
            ? patch.logo.circularCrop
            : cur.logo.circularCrop,
        logo: cur.logo.logo,
      },
      policy: {
        madeForKids:
          typeof patch.policy?.madeForKids === 'boolean'
            ? patch.policy.madeForKids
            : cur.policy.madeForKids,
        realPeopleConsented: Array.isArray(patch.policy?.realPeopleConsented)
          ? Array.from(
              new Set(
                patch.policy.realPeopleConsented
                  .filter((x): x is string => typeof x === 'string')
                  .map((x) => x.trim().slice(0, 80))
                  .filter(Boolean),
              ),
            ).slice(0, 100)
          : cur.policy.realPeopleConsented,
      },
      updatedAt: new Date().toISOString(),
    };
    this.save(next);
    return next;
  }

  public saveLogoBuffer(input: {
    data: Buffer;
    declaredMimeType?: string;
    originalName?: string;
    position?: unknown;
    size?: unknown;
    opacity?: unknown;
    circularCrop?: unknown;
  }): { ok: true; settings: ChannelMediaSettings; filePath: string } | { ok: false; error: string } {
    if (!input.data || input.data.length === 0) {
      return { ok: false, error: 'Uploaded file is empty. Please choose a PNG, JPEG, or WebP logo image.' };
    }
    if (input.data.length > MAX_LOGO_BYTES) {
      return {
        ok: false,
        error: `Logo image is too large (${Math.round(input.data.length / 1024)} KB). Maximum allowed size is 2 MB.`,
      };
    }

    const declared = (input.declaredMimeType ?? '').trim().toLowerCase();
    if (declared && declared.includes('svg')) {
      return {
        ok: false,
        error: 'SVG files are not allowed for channel logos. Please upload a PNG (transparent recommended), JPEG, or WebP image.',
      };
    }

    const detected = detectImageFormatFromBytes(input.data);
    if (!detected) {
      return {
        ok: false,
        error: 'Unsupported or invalid image file. Only valid PNG, JPEG, or WebP images are accepted.',
      };
    }

    if (declared && declared !== detected.mimeType && !(declared === 'image/jpg' && detected.mimeType === 'image/jpeg')) {
      return {
        ok: false,
        error: `File type mismatch (declared ${declared}, actual ${detected.mimeType}). Please re-export the logo as PNG, JPEG, or WebP.`,
      };
    }

    fs.mkdirSync(this.brandingDir, { recursive: true });
    const filename = `channel-logo.${detected.ext}`;
    const targetPath = path.resolve(this.brandingDir, filename);
    if (!targetPath.startsWith(this.brandingDir + path.sep)) {
      return { ok: false, error: 'Invalid logo storage path.' };
    }

    // Remove previous logo file if extension changed.
    for (const oldExt of ['png', 'jpg', 'webp']) {
      if (oldExt === detected.ext) continue;
      const oldPath = path.resolve(this.brandingDir, `channel-logo.${oldExt}`);
      if (oldPath.startsWith(this.brandingDir + path.sep) && fs.existsSync(oldPath)) {
        try {
          fs.unlinkSync(oldPath);
        } catch {
          // Ignore stale cleanup failure.
        }
      }
    }

    const tmpPath = `${targetPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, input.data);
    fs.renameSync(tmpPath, targetPath);

    const sha256 = crypto.createHash('sha256').update(input.data).digest('hex');
    const cur = this.load();
    const next: ChannelMediaSettings = {
      ...cur,
      logo: {
        ...cur.logo,
        enabled: true,
        position: input.position !== undefined ? normalizeLogoPosition(input.position, cur.logo.position) : cur.logo.position,
        size: input.size !== undefined ? normalizeLogoSize(input.size, cur.logo.size) : cur.logo.size,
        opacity: input.opacity !== undefined ? clampOpacity(input.opacity, cur.logo.opacity) : cur.logo.opacity,
        circularCrop:
          typeof input.circularCrop === 'boolean' ? input.circularCrop : cur.logo.circularCrop,
        logo: {
          filename,
          originalName: sanitizeLogoOriginalName(input.originalName),
          mimeType: detected.mimeType,
          sizeBytes: input.data.length,
          sha256,
          uploadedAt: new Date().toISOString(),
        },
      },
      updatedAt: new Date().toISOString(),
    };
    this.save(next);
    return { ok: true, settings: next, filePath: targetPath };
  }

  public removeLogo(): ChannelMediaSettings {
    const cur = this.load();
    for (const ext of ['png', 'jpg', 'webp']) {
      const p = path.resolve(this.brandingDir, `channel-logo.${ext}`);
      if (p.startsWith(this.brandingDir + path.sep) && fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // Ignore cleanup error.
        }
      }
    }
    const next: ChannelMediaSettings = {
      ...cur,
      logo: {
        ...cur.logo,
        logo: null,
      },
      updatedAt: new Date().toISOString(),
    };
    this.save(next);
    return next;
  }

  public getLogoFilePath(): string | null {
    const cur = this.load();
    if (!cur.logo.logo) return null;
    const baseName = path.basename(cur.logo.logo.filename);
    const resolved = path.resolve(this.brandingDir, baseName);
    if (!resolved.startsWith(this.brandingDir + path.sep)) return null;
    if (!fs.existsSync(resolved)) return null;
    return resolved;
  }
}

export const defaultMediaSettingsStore = new ChannelMediaSettingsStore();
