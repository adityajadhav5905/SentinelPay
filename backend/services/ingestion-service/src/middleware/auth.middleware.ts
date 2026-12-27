import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { config } from '../config';

/**
 * Only the bank's own channel (core banking system / the simulator) may push transactions.
 * It authenticates with the shared BANK_CHANNEL_API_KEY in the x-api-key header.
 * There is no token-less or demo shortcut.
 */
export const requireBankChannel = (req: Request, res: Response, next: NextFunction) => {
    const provided = req.headers['x-api-key'];
    if (typeof provided !== 'string' || !safeEqual(provided, config.bank.channelApiKey)) {
        return res.status(401).json({ error: 'Unauthorized: missing or invalid x-api-key' });
    }
    next();
};

function safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
