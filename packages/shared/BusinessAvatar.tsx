import { useState, type CSSProperties } from "react";
import { Store } from "lucide-react";
import { avatarColor } from "./avatar-color";
import "./business-avatar.css";

// Only display logos supplied by the caller. Customer names stay local.
export function BusinessAvatar({
  name,
  logo,
}: {
  name: string;
  logo?: string | null;
}) {
  const [failed, setFailed] = useState("");
  const initials = name
    .trim()
    .split(/\s+/)
    .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="pf-avatar"
      style={{ "--avatar-color": avatarColor(name) } as CSSProperties}
    >
      {logo && failed !== logo ? (
        <img
          src={logo}
          loading="lazy"
          referrerPolicy="no-referrer"
          alt=""
          onError={() => setFailed(logo)}
        />
      ) : (
        initials || <Store size={15} />
      )}
    </span>
  );
}
