import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import * as path from 'path';
import { z } from 'zod';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';
import cookieParser from 'cookie-parser';

import authRoutes from './api/auth.routes';
import adminRoutes from './api/routes';

// 1. Load Environment Variables
dotenv.config({ path: path.resolve(__dirname, '../../../.env') }); // shared backend/.env

// 2. Validate Environment Variables
const envSchema = z.object({
    PORT: z.string().default('3005'),
    SERVICE_NAME: z.string().default('admin-service'),
    DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
    JWT_SECRET: z.string().default('devforce-secret-key'),
});

try {
    envSchema.parse(process.env);
} catch (error) {
    if (error instanceof z.ZodError) {
        console.error('Invalid Environment Variables:', error.errors.map(e => `${e.path}: ${e.message}`).join(', '));
        process.exit(1);
    }
}

const app = express();
const PORT = process.env.PORT || 3005;

// Middleware
app.use(cors());
app.use(express.json());
app.use(cookieParser());

// Swagger (one spec for both the /auth and /admin routes)
const swaggerOptions = {
    definition: {
        openapi: '3.0.0',
        info: {
            title: 'Admin Service API',
            version: '1.0.0',
            description: 'Authentication (/auth) and system administration (/admin)',
        },
        servers: [
            {
                url: `http://localhost:${PORT}`,
            },
        ],
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                    description: 'Enter JWT token from /auth/login response'
                }
            }
        },
        security: [{ bearerAuth: [] }]
    },
    apis: ['./src/**/*.ts', './src/**/*.js', './dist/**/*.js'],
};
const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.get('/docs-json', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(swaggerSpec);
});

// Health Check
app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: process.env.SERVICE_NAME || 'admin-service' });
});

// Routes
app.use('/admin', adminRoutes); // admin only (requireAdmin inside)
app.use('/', authRoutes);       // /auth/... login, register, profile, Google sign-in

// Start Server (Conditional, so tests can import the app without listening)
if (require.main === module) {
    app.listen(PORT, () => {
        console.log(`✅ ${process.env.SERVICE_NAME || 'admin-service'} running on port ${PORT}`);
    });
}

export default app;
