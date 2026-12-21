import { ApiError } from "../http";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function validEmail(value: unknown): string {
  const email = str(value).trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    throw new ApiError(400, "Please enter a valid email address");
  }
  return email;
}

export function validPassword(value: unknown): string {
  const password = str(value);
  // bcrypt only reads the first 72 bytes, so we cap there to avoid surprises.
  if (password.length < 8 || Buffer.byteLength(password) > 72) {
    throw new ApiError(400, "Password must be 8 to 72 characters long");
  }
  return password;
}

export function validName(value: unknown): string {
  const name = str(value).trim();
  if (name.length < 1 || name.length > 60) {
    throw new ApiError(400, "Please enter your name (up to 60 characters)");
  }
  return name;
}
