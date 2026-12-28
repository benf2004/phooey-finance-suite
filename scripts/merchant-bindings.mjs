// One independent catalog per installation. Only one Worker runs the collector.
export function bindMerchants(config, databaseId, prefix, collector = false) {
  config.d1_databases.push({
    binding: "MERCHANT_DB",
    database_name: prefix + "-merchants",
    database_id: databaseId,
  });
  (config.r2_buckets ??= []).push({
    binding: "MERCHANT_ICONS",
    bucket_name: prefix + "-merchant-icons",
  });
  config.images = { binding: "IMAGES" };
  if (collector)
    config.triggers = { crons: [...config.triggers.crons, "*/5 * * * *"] };
}
