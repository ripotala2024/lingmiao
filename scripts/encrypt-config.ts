#!/usr/bin/env npx ts-node
/**
 * 配置文件加密CLI脚本
 *
 * 用法:
 *   SERIAL_NUMBER=xxx INPUT_FILE=xxx OUTPUT_FILE=xxx npx ts-node scripts/encrypt-config.ts
 *   或通过 upload.sh 脚本调用
 *
 * 环境变量:
 *   SERIAL_NUMBER - 加密密钥
 *   INPUT_FILE    - 输入文件路径 (如 configs/apiConfigs-cc.json 或 configs/search-ak.yaml)
 *   OUTPUT_FILE   - 输出文件路径 (如 configs/apiConfigs-cc.enc 或 configs/search-ak.enc)
 *
 * 支持格式:
 *   .json 文件 - 先 JSON.parse 验证，再压缩加密
 *   其他文件   - 直接读取原始文本，压缩加密
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import * as zlib from 'zlib';

// ========== 加密相关常量（与 cryptoHelper.ts 保持一致）==========

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const PBKDF2_ITERATIONS = 100000;
const KEY_LENGTH = 32;
const SALT = 'lingmiao-rainbow-bridge-2024';

// ========== 路径常量（通过环境变量传入）==========

const API_CONFIGS_PATH = process.env.INPUT_FILE;
const ENCRYPTED_OUTPUT_PATH = process.env.OUTPUT_FILE;

// ========== 加密函数 ==========

function deriveKey(serialNumber: string): Buffer {
  return crypto.pbkdf2Sync(
    serialNumber,
    SALT,
    PBKDF2_ITERATIONS,
    KEY_LENGTH,
    'sha256'
  );
}

function encrypt(data: Buffer, key: Buffer): Buffer {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, encrypted, authTag]);
}

function compressAndEncrypt(jsonData: object, serialNumber: string): Buffer {
  const jsonStr = JSON.stringify(jsonData);
  const jsonBuffer = Buffer.from(jsonStr, 'utf-8');
  const compressed = zlib.gzipSync(jsonBuffer);
  const key = deriveKey(serialNumber);
  return encrypt(compressed, key);
}

function compressAndEncryptText(text: string, serialNumber: string): Buffer {
  const buffer = Buffer.from(text, 'utf-8');
  const compressed = zlib.gzipSync(buffer);
  const key = deriveKey(serialNumber);
  return encrypt(compressed, key);
}

/** 判断是否为 JSON 文件 */
function isJsonFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.json';
}

// ========== 主逻辑 ==========

function main(): void {
  console.log('=== 配置文件加密工具 ===\n');

  // 1. 检查环境变量
  if (!API_CONFIGS_PATH || !ENCRYPTED_OUTPUT_PATH) {
    console.error('错误: 必须设置环境变量 INPUT_FILE 和 OUTPUT_FILE');
    console.error('用法: INPUT_FILE=xxx OUTPUT_FILE=xxx SERIAL_NUMBER=xxx npx ts-node scripts/encrypt-config.ts');
    process.exit(1);
  }

  // 2. 获取序列号
  const serialNumber = process.env.SERIAL_NUMBER;
  if (!serialNumber) {
    console.error('错误: 未设置环境变量 SERIAL_NUMBER');
    process.exit(1);
  }
  console.log(`序列号: ${serialNumber.substring(0, 3)}***`);

  // 3. 读取文件
  if (!fs.existsSync(API_CONFIGS_PATH)) {
    console.error(`错误: 文件不存在: ${API_CONFIGS_PATH}`);
    process.exit(1);
  }

  const jsonMode = isJsonFile(API_CONFIGS_PATH);
  console.log(`模式: ${jsonMode ? 'JSON' : '原始文本'}`);

  // 4. 压缩并加密
  let encryptedData: Buffer;
  try {
    if (jsonMode) {
      const content = fs.readFileSync(API_CONFIGS_PATH, 'utf-8');
      const configData = JSON.parse(content);
      console.log(`读取配置: ${API_CONFIGS_PATH}`);

      if (Array.isArray(configData)) {
        console.log(`\n包含 ${configData.length} 个渠道:`);
        configData.forEach((item: any, index: number) => {
          console.log(`  ${index + 1}. ${item.name || '(未命名)'}`);
        });
        console.log('');
      }

      encryptedData = compressAndEncrypt(configData, serialNumber);
    } else {
      const content = fs.readFileSync(API_CONFIGS_PATH, 'utf-8');
      console.log(`读取文件: ${API_CONFIGS_PATH}`);
      encryptedData = compressAndEncryptText(content, serialNumber);
    }
    console.log(`加密完成: ${encryptedData.length} 字节`);
  } catch (error: any) {
    console.error(`错误: 加密失败: ${error.message}`);
    process.exit(1);
  }

  // 5. 写入加密文件
  try {
    fs.writeFileSync(ENCRYPTED_OUTPUT_PATH, encryptedData);
    console.log(`输出文件: ${ENCRYPTED_OUTPUT_PATH}`);
  } catch (error: any) {
    console.error(`错误: 写入加密文件失败: ${error.message}`);
    process.exit(1);
  }

  console.log('\n加密成功！');
  console.log(`原始大小: ${fs.statSync(API_CONFIGS_PATH).size} 字节`);
  console.log(`加密大小: ${encryptedData.length} 字节`);
}

main();
