import type { WebContents } from 'electron';
import type { BonusKind, StreamPlatform } from '../../shared/types';

export interface ChannelReward {
  title: string;
  cost: number;
  enabled: boolean;
  paused: boolean;
  outOfStock: boolean;
  cooldownUntil: number;
  requiresInput: boolean;
  subOnly: boolean;
  bitsOnly: boolean;
}

export const USER_INTERACTION_GRACE_MS = 120_000;

export function parsePointsNumber(raw: string | null | undefined): number | null {
  const text = String(raw || '')
    .trim()
    .replace(/\u00a0/g, ' ');
  const match = /^([\d.,]+)\s*(mil|mi|k|m)?$/i.exec(text);
  if (!match) return null;
  const unit = match[2];
  const digits = match[1] ?? '';
  const valid = unit ? /^\d+(?:[.,]\d+)?$/ : /^(?:\d+|\d{1,3}([.,])\d{3}(?:\1\d{3})*)$/;
  if (!valid.test(digits)) return null;
  const multiplier = unit ? (/^(mi|m)$/i.test(unit) ? 1_000_000 : 1_000) : 1;
  const parsed = Number(unit ? digits.replace(',', '.') : digits.replace(/[.,]/g, ''));
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const rounded = Math.round(parsed * multiplier);
  return rounded <= 50_000_000 ? rounded : null;
}

export function classifyBonusReward(title: string): BonusKind | null {
  const normalized = title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (!/pok[e]?idle|xp|captur|shiny|lure|boost/i.test(normalized)) return null;
  if (/captur/.test(normalized)) return 'capture';
  if (/shiny|lure/.test(normalized)) return 'shiny';
  if (/\bxp\b/.test(normalized)) return 'xp';
  return null;
}

export function pickBestRewardForBonus(
  rewards: readonly ChannelReward[],
  kind: BonusKind,
  balance: number,
  minReserve: number,
  now = Date.now(),
): ChannelReward | null {
  let best: ChannelReward | null = null;
  for (const reward of rewards) {
    if (!reward.enabled || reward.paused || reward.outOfStock) continue;
    if (reward.requiresInput || reward.subOnly || reward.bitsOnly) continue;
    if (!Number.isFinite(reward.cooldownUntil) || reward.cooldownUntil > now) continue;
    if (!Number.isSafeInteger(reward.cost) || reward.cost <= 0) continue;
    if (best && reward.cost >= best.cost) continue;
    if (classifyBonusReward(reward.title) === kind) best = reward;
  }
  return best && balance >= best.cost + Math.max(0, minReserve) ? best : null;
}

const READ_POINTS_SCRIPT = `(platform) => {
  const hasVisibleBtn = (re) => [...document.querySelectorAll('button, a')].some((b) => b.offsetParent && re.test((b.innerText || '').trim()));
  if (platform === 'twitch') {
    if (!document.querySelector('[data-a-target="user-menu-toggle"]')) return null;
    const summary = document.querySelector('[data-test-selector="community-points-summary"]');
    if (!summary) return null;
    const bal = summary.querySelector('[data-test-selector="copo-balance-string"]');
    if (bal) return bal.innerText;
    return null;
  }
  if (!document.getElementById('chatroom-footer')) return null;
  if (hasVisibleBtn(/^(Entrar|Log in|Cadastrar-se|Sign up)$/i)) return null;
  const nums = [...document.querySelectorAll('#chatroom-footer button')]
    .filter((b) => /^[\\d.,]+\\s*(mil|mi|k|m)?$/i.test((b.innerText || '').trim()) && b.getBoundingClientRect().width > 0)
    .map((b) => ({ b, r: b.getBoundingClientRect() }));
  if (!nums.length) return null;
  const bottom = Math.max(...nums.map((n) => n.r.top));
  const row = nums.filter((n) => Math.abs(n.r.top - bottom) < 10).sort((a, b) => a.r.left - b.r.left);
  return row.length === 1 ? row[0].b.innerText : null;
}`;

const READ_TWITCH_REWARDS_SCRIPT = `(slug) => {
  const root = document.getElementById('root');
  const key = root && Object.keys(root).find((k) => /^__reactContainer/.test(k));
  if (!key) return null;
  const caches = new Set();
  const stack = [root[key].stateNode?.current || root[key]];
  for (let n = 0; stack.length && n < 60000; n++) {
    const fiber = stack.pop();
    if (!fiber) continue;
    const props = fiber.memoizedProps;
    const client = props && (props.client || props.value?.client);
    if (client?.cache?.extract) caches.add(client.cache);
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  const lookup = Object.assign({}, ...[...caches].map(c => c.extract()));
  const items = Object.values(lookup);
  const channel = items.find(x => x?.__typename === 'Channel' && String(x.login || '').toLowerCase() === slug);
  if (!channel) return null;
  const resolve = x => x?.__ref ? lookup[x.__ref] : x;
  const settings = resolve(channel.communityPointsSettings);
  const rewards = settings?.customRewards;
  if (!Array.isArray(rewards)) return null;
  return rewards.map(resolve).filter(x => x?.__typename === 'CommunityPointsCustomReward')
    .map((x) => ({
      title: String(x.title || ''),
      cost: Number(x.cost) || 0,
      enabled: Boolean(x.isEnabled),
      paused: Boolean(x.isPaused),
      outOfStock: x.isInStock === false,
      cooldownUntil: x.cooldownExpiresAt ? Date.parse(x.cooldownExpiresAt) : 0,
      requiresInput: Boolean(x.isUserInputRequired),
      subOnly: Boolean(x.isSubOnly),
      bitsOnly: x.pricingType === 'BITS',
    }));
}`;

const DETECT_KICK_CHEST_DRAWER_SCRIPT = `(() => {
  const dialogs = [...document.querySelectorAll('[role="dialog"], [data-state="open"], [class*="drawer"], [class*="modal"]')];
  for (const el of dialogs) {
    if (!el.offsetParent) continue;
    const text = (el.innerText || '').toLowerCase();
    if (/login|entrar|senha|password|c[oó]digo|code|inscrever|subscribe|gift|recompens|reward/i.test(text)) continue;
    if (/ba[uú]|chest|daily|di[aá]rio|semanal|weekly|streak|resgatar|claim/i.test(text)) {
      return true;
    }
  }
  return false;
})()`;

const REDEEM_REWARD_SCRIPT = `async (platform, rewardTitle, cost, stage) => {
  const norm = (s) => String(s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const target = norm(rewardTitle);
  const parseNum = (value) => {
    const digits = String(value).trim();
    return /^(?:\\d+|\\d{1,3}([.,])\\d{3}(?:\\1\\d{3})*)$/.test(digits) ? Number(digits.replace(/[.,]/g, '')) : null;
  };
  const visible = (b) => b.getClientRects().length && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  const lines = (el) => (el.innerText || '').split('\\n').map(norm);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const buttons = (root) => [...root.querySelectorAll('button, [role="button"]')].filter(visible);
  const card = () => buttons(document).find(b => lines(b).includes(target) && lines(b).some(x => parseNum(x) === cost));
  if (!target) return { ok: false, reason: 'missing-title' };
  if (stage === 'open') {
    let hit = card();
    if (!hit) {
      const opener = platform === 'twitch'
        ? document.querySelector('[data-test-selector="community-points-summary"] button')
        : buttons(document.querySelector('#chatroom-footer') || document.createDocumentFragment()).find(b => parseNum(b.innerText) !== null);
      if (!opener || !visible(opener)) return { ok: false, reason: 'points-btn-missing' };
      opener.click();
      await sleep(550);
      hit = card();
    }
    if (!hit) return { ok: false, reason: 'reward-not-found' };
    hit.click();
    await sleep(450);
    return { ok: true };
  }
  const confirmations = buttons(document).filter(b =>
    /^(resgatar|redeem|confirmar|confirm)(?:$|\\s)/i.test(norm(b.innerText)) &&
    !lines(b).includes(target));
  const matches = confirmations.filter(b => {
    const panel = b.closest('[role="dialog"], [data-test-selector*="reward-center"], [data-state="open"], [class*="drawer"], [class*="modal"]');
    return panel && lines(panel).includes(target) && lines(panel).some(x => parseNum(x) === cost);
  });
  if (matches.length !== 1) return { ok: false, reason: 'confirmation-missing' };
  matches[0].click();
  await sleep(500);
  return { ok: true };
}`;

export async function readChannelBalance(
  wc: WebContents,
  platform: StreamPlatform,
  exact = false,
): Promise<number | null> {
  if (wc.isDestroyed()) return null;
  try {
    const val = await wc.executeJavaScript(`(${READ_POINTS_SCRIPT})(${JSON.stringify(platform)})`);
    if (typeof val !== 'string' || (exact && /[a-z]/i.test(val))) return null;
    return parsePointsNumber(val);
  } catch {
    return null;
  }
}

export async function readChannelRewards(
  wc: WebContents,
  platform: StreamPlatform,
  channelSlug: string,
): Promise<ChannelReward[] | null> {
  if (wc.isDestroyed()) return null;
  try {
    if (platform === 'twitch') {
      const val = await wc.executeJavaScript(
        `(${READ_TWITCH_REWARDS_SCRIPT})(${JSON.stringify(channelSlug.toLowerCase())})`,
      );
      return Array.isArray(val) ? (val as ChannelReward[]) : null;
    }
    const slug = channelSlug.trim().toLowerCase();
    if (!slug) return null;
    const res = await wc.session.fetch(
      `https://kick.com/api/v2/channels/${encodeURIComponent(slug)}/rewards`,
      {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: unknown };
    if (!Array.isArray(json.data)) return null;
    return json.data.map((x: Record<string, unknown>) => ({
      title: String(x.title || ''),
      cost: Number(x.cost) || 0,
      enabled: Boolean(x.is_enabled),
      paused: Boolean(x.is_paused),
      outOfStock: false,
      cooldownUntil: 0,
      requiresInput: Boolean(x.is_user_input_required),
      subOnly: false,
      bitsOnly: false,
    }));
  } catch {
    return null;
  }
}

export async function closeKickChestIfBlocking(
  wc: WebContents,
  lastUserInteractionAt: number,
  now = Date.now(),
): Promise<boolean> {
  if (wc.isDestroyed()) return false;
  if (lastUserInteractionAt > 0 && now - lastUserInteractionAt < USER_INTERACTION_GRACE_MS) {
    return false;
  }
  try {
    const hasChest = await wc.executeJavaScript(DETECT_KICK_CHEST_DRAWER_SCRIPT);
    if (!hasChest || wc.isDestroyed()) return false;
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    return true;
  } catch {
    return false;
  }
}

export async function redeemChannelReward(
  wc: WebContents,
  platform: StreamPlatform,
  rewardTitle: string,
  cost: number,
  canProceed: () => boolean,
  expectedBalance: number,
): Promise<{ ok: boolean; reason?: string }> {
  try {
    for (const stage of ['open', 'confirm']) {
      if (stage === 'confirm' && !canProceed()) return { ok: false, reason: 'state-changed' };
      if (stage === 'confirm' && (await readChannelBalance(wc, platform, true)) !== expectedBalance) {
        return { ok: false, reason: 'balance-changed' };
      }
      if (wc.isDestroyed() || !canProceed()) return { ok: false, reason: 'state-changed' };
      const args = [platform, rewardTitle, cost, stage].map((value) => JSON.stringify(value)).join(',');
      const result = await wc.executeJavaScript(`(${REDEEM_REWARD_SCRIPT})(${args})`);
      if (result?.ok !== true) return { ok: false, reason: result?.reason ?? 'invalid-response' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'exec-error' };
  }
}
