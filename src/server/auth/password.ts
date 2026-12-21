import bcrypt from "bcryptjs";

// bcrypt adds a random salt to every password by itself and stores it inside the hash,
// so two people with the same password still get different hashes.
const COST = 12;

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, COST);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
