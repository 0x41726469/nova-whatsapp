import type { NormalizedMessage } from './types.js';

/**
 * Normalizes a phone number or PN JID into digits only.
 * Rejects non-PN JID domains such as @lid or @g.us.
 */
export function normalizePhoneNumber(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  let userPart = trimmed;
  if (trimmed.includes('@')) {
    const [rawUser, domain] = trimmed.split('@');
    if (!rawUser || !domain) {
      return null;
    }
    const lowerDomain = domain.toLowerCase();
    if (lowerDomain !== 's.whatsapp.net' && lowerDomain !== 'c.us' && lowerDomain !== 'hosted') {
      return null;
    }
    userPart = rawUser.split(':')[0] ?? '';
  }

  const digits = userPart.replace(/\D+/g, '');
  return digits.length > 0 ? digits : null;
}

/**
 * Normalizes a WhatsApp LID or LID JID into its bare identifier.
 * Rejects non-LID JID domains such as @s.whatsapp.net or @g.us.
 */
export function normalizeLid(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  let userPart = trimmed;
  if (trimmed.includes('@')) {
    const [rawUser, domain] = trimmed.split('@');
    if (!rawUser || !domain) {
      return null;
    }
    const lowerDomain = domain.toLowerCase();
    if (lowerDomain !== 'lid' && lowerDomain !== 'hosted.lid') {
      return null;
    }
    userPart = rawUser;
  }

  const bare = (userPart.split(':')[0] ?? '').trim().toLowerCase();
  return bare.length > 0 ? bare : null;
}

export interface OwnerAuthOptions {
  ownerNumbers: readonly string[];
  ownerLids: readonly string[];
}

/**
 * Fail-closed owner authentication service.
 * If both OWNER_NUMBERS and OWNER_LIDS are empty, nobody is treated as owner.
 */
export class OwnerAuthService {
  private readonly ownerNumbers: ReadonlySet<string>;
  private readonly ownerLids: ReadonlySet<string>;

  constructor(options: OwnerAuthOptions) {
    const numbers = new Set<string>();
    for (const raw of options.ownerNumbers) {
      const normalized = normalizePhoneNumber(raw);
      if (normalized) {
        numbers.add(normalized);
      }
    }

    const lids = new Set<string>();
    for (const raw of options.ownerLids) {
      const normalized = normalizeLid(raw);
      if (normalized) {
        lids.add(normalized);
      }
    }

    this.ownerNumbers = numbers;
    this.ownerLids = lids;
  }

  hasConfiguredOwners(): boolean {
    return this.ownerNumbers.size > 0 || this.ownerLids.size > 0;
  }

  isOwner(message: Pick<NormalizedMessage, 'senderId' | 'senderPhoneNumber' | 'senderLid'>): boolean {
    if (!this.hasConfiguredOwners()) {
      return false;
    }

    const candidateNumbers = [
      message.senderPhoneNumber,
      normalizePhoneNumber(message.senderId),
    ];
    for (const candidate of candidateNumbers) {
      const normalized = candidate ? normalizePhoneNumber(candidate) : null;
      if (normalized && this.ownerNumbers.has(normalized)) {
        return true;
      }
    }

    const candidateLids = [
      message.senderLid,
      normalizeLid(message.senderId),
    ];
    for (const candidate of candidateLids) {
      const normalized = candidate ? normalizeLid(candidate) : null;
      if (normalized && this.ownerLids.has(normalized)) {
        return true;
      }
    }

    return false;
  }
}
