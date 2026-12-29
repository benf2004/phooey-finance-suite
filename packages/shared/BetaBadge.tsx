import "./beta-badge.css";

export function BetaBadge() {
  return (
    <a
      className="beta-badge"
      href="https://docs.google.com/forms/d/e/1FAIpQLSeSMRoBDJnEvK1ja3SUndVBoutP8-qnSYdkMKuOM5oVyZiVkA/viewform?usp=header"
      target="_blank"
      rel="noopener noreferrer"
      aria-label="Send beta feedback"
      aria-description="Opens in a new tab"
      title="Send beta feedback"
    >
      <span>Beta</span>
    </a>
  );
}
