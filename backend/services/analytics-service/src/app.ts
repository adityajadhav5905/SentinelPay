import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import * as path from 'path';
import { z } from 'zod';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';

// 1. Load the shared backend/.env
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
process.env.SERVICE_NAME = process.env.SERVICE_NAME || 'analytics-service';

// 2. Validate environment
const envSchema = z.object({
    PORT: z.string().default('3003'),
    SERVICE_NAME: z.string().default('analytics-service'),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    KAFKA_BOOTSTRAP_SERVERS: z.string().min(1, 'KAFKA_BOOTSTRAP_SERVERS is required'),
});
const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
    console.error('Invalid Environment Variables:', parsed.error.errors.map(e => `${e.path}: ${e.message}`).join(', '));
    process.exit(1);
}

// Imported after dotenv so they see the environment
import router from './api/routes';
import { requireAuth } from './middleware/auth.middleware';
import { startKafkaConsumer } from './kafka/consumer';

const app = express();
const PORT = process.env.PORT || 3003;

app.use(cors());
app.use(express.json());

// Swagger
const swaggerSpec = swaggerJsdoc({
    definition: {
        openapi: '3.0.0',
        info: { title: 'SentinelPay Analysis API', version: '2.0.0' },
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                    description: 'Login token from admin-service /auth/login',
                },
            },
        },
        security: [{ bearerAuth: [] }],
    },
    apis: ['./src/**/*.ts', './dist/**/*.js'],
});
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.get('/docs-json', (_req, res) => res.json(swaggerSpec));

app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: process.env.SERVICE_NAME });
});

// Everything below needs a staff login
app.use(requireAuth);
app.use('/', router);

if (require.main === module) {
    (async () => {
        await startKafkaConsumer(); // retries by itself if Kafka is not ready
        app.listen(PORT, () => console.log(`✅ ${process.env.SERVICE_NAME} running on port ${PORT}`));
    })();
}

export default app;
