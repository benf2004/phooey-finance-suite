import { useEffect } from "react";
import "./account-brand.css";

// Each standalone build serves the wordmark from its own asset base.
export function AccountBrand({ logo }: { logo: string }) {
  useEffect(() => {
    const previous = document.title;
    document.title = "Sign in · phooey! account";
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <a
      className="account-brand"
      href="https://phooey.foo/"
      aria-label="phooey! account"
    >
      <img src={logo} alt="phooey!" /> account
    </a>
  );
}
