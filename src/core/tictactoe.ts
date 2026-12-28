import { randomInt } from 'node:crypto';
import { BoundedCache } from '../utils/bounded-cache.js';

export type TttCell = 'X' | 'O' | null;
export type TttMode = 'bot' | 'pvp';
export type TttStatus = 'waiting_accept' | 'active';

export interface TicTacToeSession {
  chatId: string;
  mode: TttMode;
  status: TttStatus;
  board: TttCell[];
  playerX: string;
  playerXLabel: string;
  playerO: string; // 'BOT' or senderId
  playerOLabel: string;
  turn: 'X' | 'O';
  betAmount: number;
  createdAt: number;
  expiresAt: number;
}

export interface TicTacToeManagerOptions {
  ttlMs?: number;
  maxSessions?: number;
}

const WIN_LINES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function checkTttWinner(board: readonly TttCell[]): 'X' | 'O' | 'draw' | null {
  for (const [a, b, c] of WIN_LINES) {
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return board[a];
    }
  }
  if (board.every((cell) => cell !== null)) {
    return 'draw';
  }
  return null;
}

function minimax(
  board: TttCell[],
  depth: number,
  isMaximizing: boolean,
  botMark: 'X' | 'O',
  humanMark: 'X' | 'O',
): number {
  const winner = checkTttWinner(board);
  if (winner === botMark) return 10 - depth;
  if (winner === humanMark) return depth - 10;
  if (winner === 'draw') return 0;

  if (isMaximizing) {
    let best = -Infinity;
    for (let i = 0; i < 9; i++) {
      if (board[i] === null) {
        board[i] = botMark;
        best = Math.max(best, minimax(board, depth + 1, false, botMark, humanMark));
        board[i] = null;
      }
    }
    return best;
  }

  let best = Infinity;
  for (let i = 0; i < 9; i++) {
    if (board[i] === null) {
      board[i] = humanMark;
      best = Math.min(best, minimax(board, depth + 1, true, botMark, humanMark));
      board[i] = null;
    }
  }
  return best;
}

export function chooseTttBotMove(board: readonly TttCell[], botMark: 'X' | 'O' = 'O'): number {
  const emptyIndices: number[] = [];
  for (let i = 0; i < 9; i++) {
    if (board[i] === null) {
      emptyIndices.push(i);
    }
  }
  if (emptyIndices.length === 0) return -1;

  // 20% chance of a human-like non-optimal move so Bot is fun & beatable occasionally,
  // while still blocking/taking wins 80% of the time with minimax.
  if (emptyIndices.length > 2 && randomInt(0, 100) < 20) {
    return emptyIndices[randomInt(0, emptyIndices.length)]!;
  }

  const humanMark: 'X' | 'O' = botMark === 'X' ? 'O' : 'X';
  const copy = [...board];
  let bestScore = -Infinity;
  let bestMoves: number[] = [];

  for (const idx of emptyIndices) {
    copy[idx] = botMark;
    const score = minimax(copy, 0, false, botMark, humanMark);
    copy[idx] = null;

    if (score > bestScore) {
      bestScore = score;
      bestMoves = [idx];
    } else if (score === bestScore) {
      bestMoves.push(idx);
    }
  }

  return bestMoves[randomInt(0, bestMoves.length)] ?? emptyIndices[0]!;
}

export function renderTttBoard(board: readonly TttCell[]): string {
  const numEmoji = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];
  const cellStr = (idx: number): string => {
    const val = board[idx];
    if (val === 'X') return '❌';
    if (val === 'O') return '⭕';
    return numEmoji[idx] ?? String(idx + 1);
  };
  return [
    `${cellStr(0)}${cellStr(1)}${cellStr(2)}`,
    `${cellStr(3)}${cellStr(4)}${cellStr(5)}`,
    `${cellStr(6)}${cellStr(7)}${cellStr(8)}`,
  ].join('\n');
}

export class TicTacToeManager {
  private readonly sessions: BoundedCache<string, TicTacToeSession>;
  private readonly ttlMs: number;

  constructor(options?: TicTacToeManagerOptions) {
    this.ttlMs = options?.ttlMs ?? 5 * 60_000;
    this.sessions = new BoundedCache<string, TicTacToeSession>(options?.maxSessions ?? 200);
  }

  getActive(chatId: string, nowMs = Date.now()): TicTacToeSession | null {
    const session = this.sessions.get(chatId);
    if (!session) return null;
    if (nowMs > session.expiresAt) {
      this.sessions.delete(chatId);
      return null;
    }
    return session;
  }

  startBotGame(
    chatId: string,
    playerX: string,
    playerXLabel: string,
    nowMs = Date.now(),
  ): { ok: true; session: TicTacToeSession } | { ok: false; reason: string } {
    if (this.getActive(chatId, nowMs)) {
      return {
        ok: false,
        reason: 'Masih ada game Tic-Tac-Toe aktif di chat ini. Ketik `!ttt <1-9>` atau `!ttt resign`.',
      };
    }
    const session: TicTacToeSession = {
      chatId,
      mode: 'bot',
      status: 'active',
      board: Array<TttCell>(9).fill(null),
      playerX,
      playerXLabel,
      playerO: 'BOT',
      playerOLabel: 'NOVA Bot',
      turn: 'X',
      betAmount: 0,
      createdAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
    };
    this.sessions.set(chatId, session);
    return { ok: true, session };
  }

  challengePlayer(
    chatId: string,
    playerX: string,
    playerXLabel: string,
    playerO: string,
    playerOLabel: string,
    nowMs = Date.now(),
  ): { ok: true; session: TicTacToeSession } | { ok: false; reason: string } {
    if (playerX === playerO) {
      return { ok: false, reason: 'Tidak bisa menantang diri sendiri.' };
    }
    if (this.getActive(chatId, nowMs)) {
      return {
        ok: false,
        reason: 'Masih ada game/tantangan Tic-Tac-Toe aktif di chat ini. Selesaikan atau `!ttt resign` dulu.',
      };
    }
    const session: TicTacToeSession = {
      chatId,
      mode: 'pvp',
      status: 'waiting_accept',
      board: Array<TttCell>(9).fill(null),
      playerX,
      playerXLabel,
      playerO,
      playerOLabel,
      turn: 'X',
      betAmount: 0,
      createdAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
    };
    this.sessions.set(chatId, session);
    return { ok: true, session };
  }

  acceptChallenge(
    chatId: string,
    senderId: string,
    nowMs = Date.now(),
  ): { ok: true; session: TicTacToeSession } | { ok: false; reason: string } {
    const session = this.getActive(chatId, nowMs);
    if (!session) {
      return { ok: false, reason: 'Tidak ada tantangan Tic-Tac-Toe aktif di chat ini.' };
    }
    if (session.mode !== 'pvp' || session.status !== 'waiting_accept') {
      return { ok: false, reason: 'Game sudah berjalan.' };
    }
    if (session.playerO !== senderId) {
      return { ok: false, reason: `Hanya ${session.playerOLabel} yang bisa menerima tantangan ini.` };
    }
    session.status = 'active';
    session.expiresAt = nowMs + this.ttlMs;
    return { ok: true, session };
  }

  makeMove(
    chatId: string,
    senderId: string,
    cellOneBased: number,
    nowMs = Date.now(),
  ):
    | {
        ok: true;
        session: TicTacToeSession;
        botMoveCell?: number;
        outcome: 'continue' | 'X' | 'O' | 'draw';
      }
    | { ok: false; reason: string } {
    const session = this.getActive(chatId, nowMs);
    if (!session) {
      return { ok: false, reason: 'Tidak ada game Tic-Tac-Toe aktif. Mulai dengan `!ttt` atau `!ttt challenge @user`.' };
    }
    if (session.status !== 'active') {
      return { ok: false, reason: `Menunggu ${session.playerOLabel} menerima tantangan dengan \`!ttt accept\`.` };
    }
    if (!Number.isInteger(cellOneBased) || cellOneBased < 1 || cellOneBased > 9) {
      return { ok: false, reason: 'Pilih kotak angka `1` sampai `9`.' };
    }

    const expectedPlayer = session.turn === 'X' ? session.playerX : session.playerO;
    if (senderId !== expectedPlayer) {
      if (senderId !== session.playerX && senderId !== session.playerO) {
        return { ok: false, reason: 'Kamu bukan pemain dalam sesi Tic-Tac-Toe ini.' };
      }
      return { ok: false, reason: 'Belum giliranmu!' };
    }

    const idx = cellOneBased - 1;
    if (session.board[idx] !== null) {
      return { ok: false, reason: `Kotak ${cellOneBased} sudah terisi. Pilih kotak kosong lain.` };
    }

    session.board[idx] = session.turn;
    session.expiresAt = nowMs + this.ttlMs;

    const firstOutcome = checkTttWinner(session.board);
    if (firstOutcome !== null) {
      this.sessions.delete(chatId);
      return { ok: true, session, outcome: firstOutcome };
    }

    if (session.mode === 'bot') {
      const botIdx = chooseTttBotMove(session.board, 'O');
      if (botIdx >= 0) {
        session.board[botIdx] = 'O';
      }
      const afterBot = checkTttWinner(session.board);
      if (afterBot !== null) {
        this.sessions.delete(chatId);
        return { ok: true, session, botMoveCell: botIdx + 1, outcome: afterBot };
      }
      session.turn = 'X';
      return { ok: true, session, botMoveCell: botIdx + 1, outcome: 'continue' };
    }

    session.turn = session.turn === 'X' ? 'O' : 'X';
    return { ok: true, session, outcome: 'continue' };
  }

  resign(
    chatId: string,
    senderId: string,
    nowMs = Date.now(),
  ): { ok: true; session: TicTacToeSession; winnerMark: 'X' | 'O' | null } | { ok: false; reason: string } {
    const session = this.getActive(chatId, nowMs);
    if (!session) {
      return { ok: false, reason: 'Tidak ada game Tic-Tac-Toe aktif di chat ini.' };
    }
    if (senderId !== session.playerX && senderId !== session.playerO) {
      return { ok: false, reason: 'Hanya pemain dalam game ini yang bisa menyerah / membatalkan.' };
    }
    this.sessions.delete(chatId);
    if (session.status === 'waiting_accept') {
      return { ok: true, session, winnerMark: null };
    }
    const winnerMark: 'X' | 'O' = senderId === session.playerX ? 'O' : 'X';
    return { ok: true, session, winnerMark };
  }
}
