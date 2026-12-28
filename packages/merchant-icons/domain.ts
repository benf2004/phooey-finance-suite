export function publicDomain(value: string) {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) &&
    !/(?:^|\.)(?:localhost|internal|local|invalid|test|example|arpa|onion|home|lan|localdomain|localhost\.direct|localtest\.me|lvh\.me|nip\.io|sslip\.io)$/.test(
      value,
    )
  );
}
