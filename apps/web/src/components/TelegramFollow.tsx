import { t } from '../i18n';
import { TELEGRAM_ICON } from './InfoBlocks';

/**
 * The way to hear about an order in Telegram: opens the shop's bot with this order's key.
 * Telegram lets a bot write only to people who pressed Start in it, hence the extra tap.
 * `link` is null while the shop has no bot connected; then nothing is shown.
 *
 * `linked`: the buyer typed a @username that pressed Start before, so the bot has already written
 * to them. Then there is nothing to tap: only where to look, and the link as a spare way in.
 */
export function TelegramFollow({ link, linked = false }: { link: string | null | undefined; linked?: boolean }) {
  if (!link) return null;
  if (linked) {
    return (
      <div className="tg-follow tg-follow--linked" role="status">
        <p className="tg-follow__sent">
          {TELEGRAM_ICON}
          {t.telegram.sent}
        </p>
        <p className="muted small">
          {t.telegram.sentHint}{' '}
          <a href={link} target="_blank" rel="noreferrer">
            {t.telegram.sentOpen}
          </a>
        </p>
      </div>
    );
  }
  return (
    <div className="tg-follow">
      <a className="btn btn--lg tg-follow__btn" href={link} target="_blank" rel="noreferrer">
        {TELEGRAM_ICON}
        {t.telegram.follow}
      </a>
      <p className="muted small">{t.telegram.followHint}</p>
    </div>
  );
}
