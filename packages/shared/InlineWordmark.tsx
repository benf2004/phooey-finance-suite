import "./inline-wordmark.css";

// Each standalone app supplies its local logo URL, including under suite paths.
export function InlineWordmark({ src }: { src: string }) {
  return <img className="inline-wordmark" src={src} alt="phooey!" />;
}
