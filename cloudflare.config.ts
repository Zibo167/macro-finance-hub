const config = {
  worker: {
    name: "macro-finance-hub",
    compatibilityDate: "2026-12-29",
    domains: ["macro.zibo-zhou.top"],
    workersDev: true,
    observability: {
      enabled: true,
      logs: {
        enabled: true,
      },
      traces: {
        enabled: true,
      },
    },
    assets: {
      htmlHandling: "auto-trailing-slash",
      notFoundHandling: "404-page",
    },
  },
};

export default config;
