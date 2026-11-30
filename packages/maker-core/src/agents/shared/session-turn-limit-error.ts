/** A per-conversation turn cap is recoverable with a new summarized context,
 * unlike account quota or a transient request rate limit. */
export const SESSION_TURN_LIMIT_REASON = 'session-turn-limit';

/** Only provider error codes and the explicit upstream instruction qualify.
 * A bare number, a generic rate limit, or an assistant discussing turns does not. */
export function isSessionTurnLimitErrorMessage(message: string): boolean {
  return /^\s*(?:session_turn_limit_exceeded|cindy_round_compaction_required)\s*$/i.test(message)
    || /(?:^|[\s{,;])["']?(?:providerErrorCode|code)["']?\s*[:=]\s*["']?(?:session_turn_limit_exceeded|cindy_round_compaction_required)\b/i.test(message)
    || /This conversation has reached 100 model turns\. Run \/compact to continue with a summarized context, or \/new to start a new session\./i.test(message)
    || /当前会话模型已回复\s*100\s*轮[，,]达到上限。Codex\s*请输入\s*\/compact\s*压缩上下文后继续/.test(message);
}
