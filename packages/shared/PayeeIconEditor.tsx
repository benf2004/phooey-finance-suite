import { useEffect, useRef, useState } from "react";
import { RotateCw, Upload } from "lucide-react";
import { BusinessAvatar } from "./BusinessAvatar";
import { merchantDomain } from "./merchant-domain";
import { validCustomIcon } from "./custom-icon";
import { useMerchantIcon } from "./useMerchantIcon";
import type { IconStatus } from "../merchant-icons/refresh";
import "./payee-icon-editor.css";

async function thumbnail(file: File) {
  if (
    !/^image\/(png|jpeg|webp)$/.test(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw Error("Choose a PNG, JPEG or WebP up to 5 MB.");
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("Couldn’t resize that image.");
    const scale = 64 / Math.max(image.width, image.height);
    const w = image.width * scale,
      h = image.height * scale;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, (64 - w) / 2, (64 - h) / 2, w, h);
    const url = canvas.toDataURL("image/png");
    if (!validCustomIcon(url)) throw Error("Choose a simpler image.");
    return url;
  } finally {
    image.close();
  }
}

type Props = {
  base?: string;
  name: string;
  saved?: string;
  savedName?: string;
  domain: string;
  icon?: string;
  change: (icon: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
};
export function PayeeIconEditor({
  base,
  name,
  saved,
  savedName,
  domain,
  icon,
  change,
  busy,
  setBusy,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<IconStatus>();
  const [retry, setRetry] = useState(0);
  const handled = useRef(0);
  const site = merchantDomain(domain);
  const savedSite = domain.trim() && site === saved ? site : "";
  const automatic = useMerchantIcon(
    !domain.trim() && !saved && !icon ? base : undefined,
    savedName ?? "",
    0,
  );
  useEffect(() => {
    setStatus(undefined);
    if (!base || !savedSite || icon) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let count = 0;
    async function check(force: boolean) {
      try {
        const response = await fetch(base + "/merchant-icons/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: savedSite, retry: force }),
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const result: IconStatus = await response.json();
        if (controller.signal.aborted) return;
        setStatus(result);
        if (result.state === "pending") {
          if (count++ < 25) timer = setTimeout(() => void check(false), 5000);
          else setStatus({ ...result, state: "unavailable" });
        }
        if (count && result.state !== "pending")
          window.dispatchEvent(new Event("merchant-icons-changed"));
      } catch {
        if (!controller.signal.aborted) setStatus({ state: "unavailable" });
      }
    }
    const force = retry !== handled.current;
    handled.current = retry;
    void check(force);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, savedSite, retry, icon]);

  const preview =
    icon ||
    (savedSite && status?.asset
      ? base + "/merchant-icons/" + status.asset
      : automatic);
  const text = busy
    ? "Preparing image…"
    : icon
      ? "Custom icon"
      : !base
        ? "Payee icon"
        : !domain.trim()
          ? automatic
            ? "Automatic icon"
            : "Payee icon"
          : !savedSite
            ? "Save to look up this website"
            : !status
              ? "Checking icon…"
              : {
                  pending: "Looking for an icon…",
                  ready:
                    status.source === "Manual"
                      ? "Shared icon"
                      : status.source === "Logo.dev"
                        ? "Logo.dev"
                        : "Website icon",
                  missing: status.asset
                    ? "Kept previous icon"
                    : "No icon found",
                  failed: "Lookup failed",
                  unavailable: "Couldn’t check icon",
                }[status.state];
  async function upload(file: File) {
    setBusy(true);
    setError("");
    try {
      change(await thumbnail(file));
    } catch (err) {
      setError(
        err instanceof Error && err.name === "Error"
          ? err.message
          : "Couldn’t read that image.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="payee-image-control">
      <BusinessAvatar name={name} logo={preview} />
      <span role="status">{text}</span>
      <div>
        {icon ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              change("");
              setError("");
            }}
          >
            Remove
          </button>
        ) : (
          base &&
          savedSite &&
          status?.source !== "Manual" && (
            <button
              type="button"
              disabled={busy || !status || status.state === "pending"}
              onClick={() => {
                setError("");
                setRetry((n) => n + 1);
              }}
            >
              <RotateCw aria-hidden="true" size={14} />
              Retry
            </button>
          )
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" size={14} />
          {icon ? "Replace" : "Upload icon"}
        </button>
        <input
          hidden
          ref={input}
          aria-label="Choose icon file"
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
