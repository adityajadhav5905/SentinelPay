import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';

declare global {
    namespace Express {
        interface Request {
            user?: {
                userId: string;
                email: string;
                role: string;
            };
        }
    }
}

/**
 * Bank staff only: a valid login token (JWT from admin-service /auth/login) is required.
 * The token may come from the Authorization header or, for the SSE stream, ?token=.
 */
export const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    let token = req.headers.authorization?.split(' ')[1];
    if (!token && typeof req.query.token === 'string') {
        token = req.query.token;
    }
    if (!token) {
        return res.status(401).json({ error: 'Unauthorized - No Token Provided' });
    }

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET || 'devforce-secret-key') as {
            userId: string;
            email: string;
            role: string;
        };
        req.user = { userId: decoded.userId, email: decoded.email, role: decoded.role };
        next();
    } catch {
        return res.status(401).json({ error: 'Unauthorized - Invalid Token' });
    }
};

export const requireAdmin = (req: Request, res: Response, next: NextFunction) => {
    if (req.user?.role !== 'ADMIN') {
        return res.status(403).json({ error: 'Forbidden - Admin only' });
    }
    next();
};
