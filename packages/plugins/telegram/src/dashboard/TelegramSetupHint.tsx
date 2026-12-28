// The last step of the first-run setup: vonzio can be used from Telegram too.
// Only where there is a shared bot, which takes one tap; making one's own is
// for Settings.

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import type { OnboardingStepProps } from "@vonzio/dashboard-registry";
import { Button } from "@vonzio/dashboard/brand/components";
import { connectTelegramPlatform, fetchTelegramBots, fetchTelegramConfig, type TelegramBot } from "./api.js";
import "./telegram-setup-hint.css";

export async function canOfferTelegram(): Promise<boolean> {
  const config = await fetchTelegramConfig();
  if (!config.platformBot || !config.publicReachable) return false;
  return !(await fetchTelegramBots()).bots.some((b) => b.linked);
}

export function TelegramSetupHint({ onNext, onSkip }: OnboardingStepProps) {
  const [bot, setBot] = useState<TelegramBot | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");
  const waiting = !!bot && !bot.linked;

  async function connect() {
    setConnecting(true); setError("");
    try {
      // Asked for before, and left.
      const known = (await fetchTelegramBots()).bots.find((b) => b.is_platform_owned);
      setBot(known ?? await connectTelegramPlatform());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Telegram could not be connected. Try again.");
    }
    setConnecting(false);
  }

  const id = bot?.id;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      fetchTelegramBots()
        .then(({ bots }) => { const now = bots.find((b) => b.id === id); if (now?.linked) setBot(now); })
        .catch(() => { /* asked again shortly */ });
    }, 2500);
    return () => clearInterval(timer);
  }, [waiting, id]);

  if (bot?.linked) {
    return (
      <div className="tg-hint" role="status">
        <h2>Telegram is connected</h2>
        <p>Write to <b>@{bot.bot_username}</b> whenever you like: your agent answers there.</p>
        <Button onClick={onNext}>Start chatting</Button>
      </div>
    );
  }

  return (
    <div className="tg-hint">
      <h2>Chat from Telegram too</h2>
      <p>Write to your agents from your phone and get their answers there. Only you can reach them.</p>
      {waiting && bot.link_url ? (
        <>
          <div className="tg-hint__qr">
            <span><QRCodeSVG value={bot.link_url} size={148} level="M" title="Link to the bot in Telegram" /></span>
            <p>Scan it with your phone's camera, then tap <b>Start</b> in Telegram.</p>
          </div>
          <a className="tg-hint__open" href={bot.link_url} target="_blank" rel="noopener noreferrer">Open in Telegram</a>
          <p className="tg-hint__wait" role="status">Waiting for you to tap Start…</p>
        </>
      ) : (
        <Button onClick={() => void connect()} disabled={connecting}>{connecting ? "Preparing…" : "Connect Telegram"}</Button>
      )}
      {error && <p className="tg-hint__error" role="alert">{error}</p>}
      <button type="button" className="tg-hint__skip" onClick={onSkip}>Not now</button>
      <p className="tg-hint__foot">You can do this later in Settings → Integrations.</p>
    </div>
  );
}
