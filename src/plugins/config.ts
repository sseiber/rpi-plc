import {
    envSchema,
    JSONSchemaType
} from 'env-schema';
import {
    FastifyInstance,
    FastifyPluginAsync
} from 'fastify';
import fp from 'fastify-plugin';
import nodePath from 'node:path';
import { getDirname, exMessage } from '../utils/index.js';
import { GPIOPinMode, IPlcDeviceConfig } from '../models/index.js';

export const PluginName = 'config';

// Everything the service needs is an environment variable, delivered by the stack's
// .env in deployment and by configs/${NODE_ENV}.env in local development. The device
// settings used to live in a plcConfig.json that had to be copied onto the device by
// hand; as variables they deploy with the stack and cannot drift.
interface IRpiPlcEnv {
    LOG_LEVEL: string;
    PORT: string;

    LIGHT_RED_PIN: number;
    LIGHT_YELLOW_PIN: number;
    LIGHT_GREEN_PIN: number;

    TFLUNA_SERIAL: string;
    TFLUNA_BAUD_RATE: number;
    TFLUNA_SAMPLE_RATE: number;
    TFLUNA_WARNING_DISTANCE: number;
    TFLUNA_DANGER_DISTANCE: number;
    TFLUNA_AUTO_START: boolean;
}

interface IRpiPlcConfig {
    env: IRpiPlcEnv;
    plcDeviceConfig: IPlcDeviceConfig;
}

const text = (defaultValue: string) => ({ type: 'string' as const, default: defaultValue });
const integer = (defaultValue: number) => ({ type: 'integer' as const, default: defaultValue, minimum: 0 });

// env-schema coerces the string values from the environment to these types
const configSchema: JSONSchemaType<IRpiPlcEnv> = {
    type: 'object',
    properties: {
        LOG_LEVEL: text('debug'),
        PORT: text('9092'),

        LIGHT_RED_PIN: integer(17),
        LIGHT_YELLOW_PIN: integer(18),
        LIGHT_GREEN_PIN: integer(19),

        TFLUNA_SERIAL: text('/dev/ttyAMA0'),
        TFLUNA_BAUD_RATE: integer(115_200),
        TFLUNA_SAMPLE_RATE: integer(2),
        TFLUNA_WARNING_DISTANCE: integer(80),
        TFLUNA_DANGER_DISTANCE: integer(60),
        TFLUNA_AUTO_START: { type: 'boolean', default: true }
    },
    required: [
        'LOG_LEVEL',
        'PORT',
        'LIGHT_RED_PIN',
        'LIGHT_YELLOW_PIN',
        'LIGHT_GREEN_PIN',
        'TFLUNA_SERIAL',
        'TFLUNA_BAUD_RATE',
        'TFLUNA_SAMPLE_RATE',
        'TFLUNA_WARNING_DISTANCE',
        'TFLUNA_DANGER_DISTANCE',
        'TFLUNA_AUTO_START'
    ]
};

const buildPlcDeviceConfig = (env: IRpiPlcEnv): IPlcDeviceConfig => ({
    indicatorLightDeviceRed: { pin: env.LIGHT_RED_PIN, mode: GPIOPinMode.Output },
    indicatorLightDeviceYellow: { pin: env.LIGHT_YELLOW_PIN, mode: GPIOPinMode.Output },
    indicatorLightDeviceGreen: { pin: env.LIGHT_GREEN_PIN, mode: GPIOPinMode.Output },
    tfLunaDevice: {
        deviceId: '',
        serialPort: env.TFLUNA_SERIAL,
        buadRate: env.TFLUNA_BAUD_RATE,
        sampleRate: env.TFLUNA_SAMPLE_RATE,
        warningDistance: env.TFLUNA_WARNING_DISTANCE,
        dangerDistance: env.TFLUNA_DANGER_DISTANCE,
        autoStart: env.TFLUNA_AUTO_START
    }
});

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface IConfigPluginOptions { }

// eslint-disable-next-line @typescript-eslint/require-await
const configPlugin: FastifyPluginAsync<IConfigPluginOptions> = async (server: FastifyInstance, _options: IConfigPluginOptions): Promise<void> => {
    server.log.info({ tags: [PluginName] }, `Registering...`);

    try {
        const envConfig = envSchema<IRpiPlcEnv>({
            schema: configSchema,
            data: process.env,
            dotenv: {
                path: nodePath.resolve(getDirname(import.meta.url), `../../configs/${process.env.NODE_ENV}.env`)
            }
        });

        for (const [key, value] of Object.entries(envConfig)) {
            if (value === undefined || value === '') {
                throw new Error(`envConfig missing required value for: ${key}`);
            }
        }

        const plcDeviceConfig = buildPlcDeviceConfig(envConfig);

        const pins = [envConfig.LIGHT_RED_PIN, envConfig.LIGHT_YELLOW_PIN, envConfig.LIGHT_GREEN_PIN];
        if (new Set(pins).size !== pins.length) {
            throw new Error(`envConfig assigns the same GPIO pin more than once: ${pins.join(', ')}`);
        }

        server.decorate(PluginName, {
            env: envConfig,
            plcDeviceConfig
        });
    }
    catch (ex) {
        server.log.error({ tags: [PluginName] }, `registering failed: ${exMessage(ex)}`);

        throw ex;
    }
};

declare module 'fastify' {
    interface FastifyInstance {
        [PluginName]: IRpiPlcConfig;
    }
}

export default fp(configPlugin, {
    fastify: '5.x',
    name: PluginName
});
