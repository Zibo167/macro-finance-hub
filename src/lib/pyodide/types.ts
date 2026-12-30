import type { MetricMetadata } from "../quant/metadata";
import type { CalendarOptions, GapStrategy, PreparedTimeSeries, TimeInterval } from "../quant/timeIndex";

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
  /** Original legs in formula order, aligned with dates, when estimating a derived series. */
  spreadInputs?: [number | null, number | null][];
  metadata?: MetricMetadata;
  sourceWasUnsorted?: boolean;
  gapStrategy?: GapStrategy;
  calendar?: CalendarOptions;
};

export type AdfSettings = { regression: Regression; autolag: Autolag; lag: number };
export type Settings = {
  adf: AdfSettings;
  arima: { p: 0 | 1 | 2 | 3; d: 0 | 1 | 2 | "auto"; q: 0 | 1 | 2; h: number; adfSettings?: AdfSettings };
  garch: { transform: Transform; periodsPerYear: number };
  coint_var: {
    y: string; x: string; lag: "auto" | Lag; mode: VarMode;
    adfSettings?: AdfSettings; exploratory?: boolean;
  };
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
  stars: "" | "*" | "**" | "***";
  reject5pct: boolean;
};
export type AdfRow = TestResult & {
  usedLag: number;
  /** Regression observations after transformation and lag loss, not the level sample size. */
  nObs: number;
  isStationary5pct: boolean;
  disagreement: boolean;
  explanation: string | null;
};
export type AdfTest = AdfRow & {
  values: number[];
  acf: number[];
  pacf: number[];
  bound: number;
};
export type IntegrationOrder = "I(0)" | "I(1)" | "undetermined";
export type AdfEvidence = {
  regression: Regression;
  autolag: Autolag;
  lag: number | null;
  sampleSize: number;
  level: AdfRow;
  diff: AdfRow;
  integrationOrder: IntegrationOrder;
  orderLabel: string;
  warning: string | null;
};
export type AdfResult = AdfEvidence & {
  task: "adf";
  dates: string[];
  level: AdfTest;
  diff: AdfTest;
  comparisons: AdfEvidence[];
  selectionNote: string;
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
  d: 0 | 1 | 2;
  adfEvidence: AdfEvidence | null;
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

export type AutoVarGate = "pause" | "review_transform" | "continue_diagnostics";
export type CointVarResult = {
  task: "coint_var";
  dates: string[];
  columns: string[];
  pearson: number[][];
  spearman: number[][];
  integrationEvidence: Record<string, AdfEvidence>;
  cointegrationPrerequisiteMet: boolean;
  cointegrationWarning: string | null;
  coint: (TestResult | { statistic: null }) & {
    intercept: number;
    slope: number;
    rSquared: number;
    residuals: number[];
  };
  autoGate: AutoVarGate;
  varPaused: boolean;
  exploratory: boolean;
  uncertainVariables: string[];
  lag: Lag | null;
  mode: Exclude<VarMode, "auto">;
  varTransform: {
    requested: VarMode;
    mode: Exclude<VarMode, "auto">;
    strategy: "continuous" | "longest-contiguous";
    interval: TimeInterval;
    inputInterval: TimeInterval;
    shockOrder: string[];
    interpretation: string;
    warning: string | null;
  };
  stable: boolean | null;
  // [horizon 0..12][response][impulse] in columns order; null when automatic VAR is paused.
  irf: { orth_irfs: number[][][]; stderr: number[][][]; lower: number[][][]; upper: number[][][] } | null;
};
export type ModelSample = Omit<PreparedTimeSeries, "rows">;
export type ModelResult = {
  sourceMetadata: MetricMetadata | null;
  metadata: MetricMetadata | null;
  sample: ModelSample;
} & (
  | { task: Task; kind: "segmented-diff" }
  | ({ kind: "model" } & (AdfResult | ArimaResult | GarchResult | CointVarResult))
);

export type EngineStatus = {
  type: "status";
  stage: "loading-runtime" | "loading-packages" | "ready" | "running";
  message: string;
  progress: number;
};
export type WorkerRequest =
  | { type: "init"; scripts: Record<Task, string> }
  | ({ type: "run"; requestId: number } & ModelRequest);
export type ModelIssue = {
  headline: string;
  guidance: string;
  diagnosticDetails: { raw: string; adfEvidence?: AdfEvidence };
} & (
  | { kind: "statistical_block"; code: "statistical_precondition" | "undetermined_order" | "time_gap"
      | "insufficient_sample" | "invalid_spread"; suggestedAction: "return_adf" | "inspect_diagnostics" }
  | { kind: "runtime_error"; code: "engine_load" | "worker_start" | "worker_message" | "execution" | "timeout";
      suggestedAction: "reset_engine" }
);
export type WorkerResponse = EngineStatus
  | { type: "result"; requestId: number; result: ModelResult }
  | ({ type: "error"; requestId?: number; fatal: boolean } & ModelIssue);
