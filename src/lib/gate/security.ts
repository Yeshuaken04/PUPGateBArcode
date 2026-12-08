import crypto from 'crypto';
import { NextRequest } from 'next/server';

const MIN_SECRET_LENGTH = 24;

/**
 * Authenticates hardware devices (Raspberry Pi gate agent, LAN bridge) by a
 * shared Bearer secret. Fails CLOSED: if GATE_API_SECRET is missing or weak,
 * no device is accepted (previously any non-empty token was accepted).
 */
export function verifyDeviceAuth(request: NextRequest): { authorized: boolean; reason?: string } {
  const configuredSecret = process.env.GATE_API_SECRET || '';
  if (configuredSecret.length < MIN_SECRET_LENGTH || configuredSecret.includes('change_me')) {
    console.error('[DEVICE_AUTH] GATE_API_SECRET is not configured or too short; rejecting device request.');
    return { authorized: false, reason: 'Device authentication is not configured on the server' };
  }

  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return { authorized: false, reason: 'Authorization header with Bearer token is required' };
  }

  // Constant-time comparison on fixed-length digests (avoids length leak)
  const a = crypto.createHash('sha256').update(token).digest();
  const b = crypto.createHash('sha256').update(configuredSecret).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    return { authorized: false, reason: 'Invalid gate device authentication secret' };
  }
  return { authorized: true };
}

export function hashDeviceSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}
