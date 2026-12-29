export const PBKDF2_ITERATIONS: number;
export const ACTIVATION_WINDOW_SEC: number;
export function derivePbkdf2(secret: string, saltBytes: Uint8Array, iterations?: number): Promise<Uint8Array>;
export function sha256Hex(text: string): Promise<string>;
export function validateNewPassword(
  newPassword: string,
  confirmPassword: string,
  previous: string,
  activationCode?: string,
): void;
