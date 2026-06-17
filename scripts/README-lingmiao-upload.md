# 灵妙配置上传脚本

依赖：ossutil（已配置 AK）、Node + npx ts-node、环境变量 SERIAL_NUMBER。

源文件放 `configs/`：
- apiConfigs-cc.json — 渠道数组 [{ name, config: { env, model } }]
- commonConfigs.json — { acemcp: { baseUrl, token }, ... }
- search-ak.yaml — 搜索 AK（可选）

用法：
- `SERIAL_NUMBER=xxx ./scripts/upload.sh` — 加密上传三件套到 oss://lingmiao-download/ccs/$SERIAL_NUMBER/
- `./scripts/upload.sh worker` — 仅同步 install_worker.sh（OSS 对象名 install-worker.sh）

加密算法须与后端 common_config.rs 解密一致：AES-256-GCM, IV16, PBKDF2-SHA256(salt=lingmiao-rainbow-bridge-2024, 100000, 32), 先 gzip。
