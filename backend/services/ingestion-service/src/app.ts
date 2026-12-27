import express from 'express';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';
import swaggerJsdoc from 'swagger-jsdoc';
import { config } from './config';
import router from './api/routes';
import { kafkaProducer } from './kafka/producer';
import { contextService } from './services/context.service';

const app = express();
const PORT = config.port;

app.use(cors({
    origin: true,
    credentials: true,
    allowedHeaders: ['Content-Type', 'x-api-key'],
}));
app.use(express.json());

// Swagger
const swaggerSpec = swaggerJsdoc({
    definition: {
        openapi: '3.0.0',
        info: { title: 'SentinelPay Ingestion API', version: '2.0.0' },
    },
    apis: ['./src/**/*.ts', './dist/**/*.js'],
});
app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.get('/docs-json', (_req, res) => res.json(swaggerSpec));

app.use('/v1', router);

app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: config.serviceName });
});

if (require.main === module) {
    const startServer = async () => {
        try {
            await contextService.connect();
            await kafkaProducer.connect();
            app.listen(PORT, () => console.log(`✅ ${config.serviceName} running on port ${PORT}`));
        } catch (error) {
            console.error('❌ Failed to start server:', error);
            process.exit(1);
        }
    };
    startServer();

    const shutdown = async () => {
        console.log('Shutting down...');
        await kafkaProducer.disconnect();
        await contextService.disconnect();
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

export default app;
