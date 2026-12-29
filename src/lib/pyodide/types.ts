export type Task = "adf" | "arima" | "garch" | "coint_var";
export type Regression = "c" | "ct" | "n";
export type Autolag = "AIC" | "BIC" | "fixed";
export type VarMode = "auto" | "level" | "diff";
export type Transform = "diff" | "pct_return";
export type Lag = 1 | 2 | 3 | 4;

export type ModelData = {
  dates: string[];
  columns: string[];
  values: (number | null)[][];
};

export type Settings = {
  adf: { regression: Regression; autolag: Autolag; lag: number };
  arima: { p: 0 | 1 | 2 | 3; d: 0 | 1 | 2; q: 0 | 1 | 2; h: number };
  garch: { transform: Transform; periodsPerYear: number };
  coint_var: { y: string; x: string; lag: "auto" | Lag; mode: VarMode };
};

export type ModelRequest = {
  [K in Task]: { task: K; payload: ModelData & Settings[K] }
}[Task];

export type Points = (number | null)[];
export type CriticalValues = Record<"1%" | "5%" | "10%", number>;
export type TestResult = {
  statistic: number;
  pValue: number;
  criticalValues: CriticalValues;
};
export type AdfTest = TestResult & {
  usedLag: number;
  nObs: number;
  isStationary5pct: boolean;
  values: number[];
  acf: number[];
  pacf: number[];
  bound: number;
};
export type AdfResult = {
  task: "adf";
  dates: string[];
  level: AdfTest;
  diff: AdfTest;
  integrationOrder: "I(0)" | "I(1)" | "I(2+)";
};

export type Parameter = {
  name: string;
  coef: number;
  stdErr: number | null;
  pValue: number | null;
};
type Fit = {
  dates: string[];
  logLikelihood: number;
  aic: number;
  bic: number;
  converged: boolean;
};
export type ArimaResult = Fit & {
  task: "arima";
  parameters: (Parameter & { z: number | null })[];
  rmse: number;
  mae: number;
  ljungBox: { lag: number; statistic: number; pValue: number };
  observed: number[];
  fitted: Points;
  forecast: number[];
  lower: number[];
  upper: number[];
};
export type GarchResult = Fit & {
  task: "garch";
  parameters: (Parameter & { t: number | null })[];
  persistence: number;
  halfLife: number;
  unconditionalVolatility: number;
  annualizedVolatility: number;
  returns: number[];
  volatility: number[];
  standardizedResiduals: number[];
};

export type CointVarResult = {
  task: "coint_var";
  dates: string[];
  columns: string[];
  pearson: number[][];
  spearman: number[][];
  coint: TestResult & {
    intercept: number;
    slope: number;
    rSquared: number;
    residuals: number[];
  };
  lag: Lag;
  mode: Exclude<VarMode, "auto">;
  stable: boolean;
  // [horizon 0..12][response][impulse] in columns order.
  irf: { orth_irfs: number[][][]; stderr: number[][][]; lower: number[][][]; upper: number[][][] };
};
export type ModelResult = AdfResult | ArimaResult | GarchResult | CointVarResult;

export type EngineStatus = {
  type: "status";
  stage: "loading-runtime" | "loading-packages" | "ready" | "running";
  message: string;
  progress: number;
};
export type WorkerRequest =
  | { type: "init"; scripts: Record<Task, string> }
  | ({ type: "run"; requestId: number } & ModelRequest);
export type WorkerResponse = EngineStatus
  | { type: "result"; requestId: number; result: ModelResult }
  | { type: "error"; requestId?: number; message: string; fatal: boolean };
