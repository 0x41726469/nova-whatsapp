import { ChatAccessControl } from './natural-chat.js';
import type { GroupSettingsRepository } from './repositories.js';
import type {
  CommandLogger,
  GroupParticipantsEvent,
  GroupUpdateEvent,
  MessagingGateway,
} from './types.js';

export interface GroupEventHandlerOptions {
  gateway: MessagingGateway;
  groupSettingsRepository: GroupSettingsRepository;
  allowedGroupIds?: readonly string[];
  logger: CommandLogger;
}

function formatMentionTag(jid: string): string {
  const local = jid.split('@')[0]?.split(':')[0] ?? jid;
  return `@${local}`;
}

export function renderWelcomeTemplate(
  template: string | null,
  params: { userMentions: string; groupSubject: string },
): string {
  const raw = template?.trim()
    ? template
    : 'Selamat datang {user} di *{group}*!';
  return raw
    .replace(/\{user\}/gi, params.userMentions)
    .replace(/\{group\}/gi, params.groupSubject);
}

/**
 * Handles group participant and metadata update events with strict opt-in per group (default OFF).
 */
export class GroupEventHandler {
  private readonly gateway: MessagingGateway;
  private readonly groupSettingsRepository: GroupSettingsRepository;
  private readonly accessControl: ChatAccessControl | undefined;
  private readonly logger: CommandLogger;

  constructor(options: GroupEventHandlerOptions) {
    this.gateway = options.gateway;
    this.groupSettingsRepository = options.groupSettingsRepository;
    this.accessControl =
      options.allowedGroupIds !== undefined
        ? new ChatAccessControl({ allowedGroupIds: options.allowedGroupIds })
        : undefined;
    this.logger = options.logger;
  }

  async handleParticipantsUpdate(event: GroupParticipantsEvent): Promise<void> {
    if (!event.participants.length) {
      return;
    }
    if (this.accessControl && !this.accessControl.isGroupAllowed(event.chatId)) {
      this.logger.debug({ chatId: event.chatId }, 'Ignoring group participant event outside allowlist');
      return;
    }

    let settings;
    try {
      settings = await this.groupSettingsRepository.getByChatId(event.chatId);
    } catch (error) {
      this.logger.warn({ err: error, chatId: event.chatId }, 'Failed to load group settings');
      return;
    }

    if (!settings) {
      return;
    }

    const groupInfo = this.gateway.getGroupInfo
      ? await this.gateway.getGroupInfo(event.chatId).catch(() => null)
      : null;
    const groupSubject = groupInfo?.subject ?? 'Grup Ini';
    const userMentions = event.participants.map(formatMentionTag).join(', ');

    try {
      if (event.action === 'add' && settings.welcomeEnabled) {
        const text = renderWelcomeTemplate(settings.welcomeMessage, {
          userMentions,
          groupSubject,
        });
        await this.gateway.sendText(event.chatId, text, undefined, event.participants);
        return;
      }

      if (event.action === 'remove' && settings.leaveEnabled) {
        await this.gateway.sendText(
          event.chatId,
          `Sampai jumpa ${userMentions} dari *${groupSubject}*.`,
          undefined,
          event.participants,
        );
        return;
      }

      if ((event.action === 'promote' || event.action === 'demote') && settings.eventsEnabled) {
        const label =
          event.action === 'promote'
            ? `${userMentions} sekarang menjadi *Admin* di *${groupSubject}*.`
            : `${userMentions} tidak lagi menjadi Admin di *${groupSubject}*.`;
        await this.gateway.sendText(event.chatId, label, undefined, event.participants);
      }
    } catch (error) {
      this.logger.warn(
        { err: error, chatId: event.chatId, action: event.action },
        'Failed to deliver group participant event notification',
      );
    }
  }

  async handleGroupUpdate(event: GroupUpdateEvent): Promise<void> {
    if (this.accessControl && !this.accessControl.isGroupAllowed(event.chatId)) {
      this.logger.debug({ chatId: event.chatId }, 'Ignoring group update event outside allowlist');
      return;
    }
    let settings;
    try {
      settings = await this.groupSettingsRepository.getByChatId(event.chatId);
    } catch (error) {
      this.logger.warn({ err: error, chatId: event.chatId }, 'Failed to load group settings');
      return;
    }

    if (!settings?.eventsEnabled) {
      return;
    }

    const changes: string[] = [];
    if (event.subject !== undefined) {
      changes.push(`Nama grup diubah menjadi *${event.subject}*`);
    }
    if (event.description !== undefined) {
      changes.push('Deskripsi grup diperbarui');
    }
    if (event.announce !== undefined) {
      changes.push(
        event.announce
          ? 'Grup sekarang hanya mengizinkan *Admin* mengirim pesan'
          : 'Semua anggota sekarang dapat mengirim pesan',
      );
    }
    if (event.restrict !== undefined) {
      changes.push(
        event.restrict
          ? 'Edit info grup sekarang dibatasi hanya untuk *Admin*'
          : 'Edit info grup dibuka untuk semua anggota',
      );
    }

    if (changes.length === 0) {
      return;
    }

    try {
      await this.gateway.sendText(
        event.chatId,
        `*Group Update*\n- ${changes.join('\n- ')}`,
      );
    } catch (error) {
      this.logger.warn(
        { err: error, chatId: event.chatId },
        'Failed to deliver group update notification',
      );
    }
  }
}
