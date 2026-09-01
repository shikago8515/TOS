## [1.0.0-beta.3.202](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.201...v1.0.0-beta.3.202) (2026-09-01)

### 问题修复

* **dispatch:** 恢复 Validate 后 Approve 点击链路 ([a58808a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a58808ad87f11baad47dcdca8771c517a4573acd))

## [1.0.0-beta.3.201](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.200...v1.0.0-beta.3.201) (2026-09-01)

### 新增功能

* **jessca:** 支持 TC INV 多文件独立生成 ([953cc81](http://172.16.48.208:3001/luenthai-ai/TOS/commit/953cc81a2867788641a813b460cee4256ce0aa32))

## [1.0.0-beta.3.200](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.199...v1.0.0-beta.3.200) (2026-09-01)

### 问题修复

* **frontend:** 修复旧资源加载失败无响应 ([2814bf0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2814bf0977851b6682e7d00d78a5652ee05e16e8))

## [1.0.0-beta.3.199](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.198...v1.0.0-beta.3.199) (2026-09-01)

### 问题修复

* **deploy:** 修复北京部署脚本 UTF-8 输入解码 ([5a153ab](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5a153abeb7d113f6bc7f83bd589bbff59cff00b0))

## [1.0.0-beta.3.198](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.197...v1.0.0-beta.3.198) (2026-09-01)

### 新增功能

* 小助手下载后自动绑定当前账号 ([cfbdacc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cfbdacccdf53374304a1080160101993e316007a))

## [1.0.0-beta.3.197](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.196...v1.0.0-beta.3.197) (2026-08-31)

### 新增功能

* 完善智能监控与可信小助手链路 ([12590fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12590fa76c9453db6a95cb4a402b6c8c03c3e5bd))

### 问题修复

* **ci:** 修复全仓库检查阻塞项 ([ee33eca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee33ecae19f48b0f3da20ae77d33b0e237aa956c))
* **cloudreve:** 注入共享群组运行配置 ([3e5cdad](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3e5cdad0ca4f8a58596adcfb092510186c85790e))
* **database:** 移除跨模块工作表入口 ([6ce9d3d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ce9d3dbe6a65b48ddaeb30cd9ac317d2e5909ef))
* **dev:** repair hybrid and server backend proxies ([fb04c3f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fb04c3f8c1e4eb5afd61f6fdf461978158734fb7))
* **excel:** validate outputs and record failures consistently ([48c9ee0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/48c9ee09f572b9ec0087cec69926c07925f215a6))
* **frontend-electron:** add authenticated streaming binary transport ([3806700](http://172.16.48.208:3001/luenthai-ai/TOS/commit/380670010239afa41ae58a9ac564b70abfbe895c))
* **history:** separate server history from local pending results ([0d52c76](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0d52c76bc4cc37716aafeff94b3b7af0855d5c0a))
* **identity:** 恢复重新批准的小助手绑定 ([0c6f64d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0c6f64dac045b8b816c5cd02fa46786da14dfa20))
* **jane:** 修复成品表合并核对超时 ([83b40e4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83b40e41f87d2a65bc2c10015aa302fd2de50ebb))
* **jessca:** 修正 TC INV 日期抓取 ([5296a97](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5296a972004eeab47b6861eab48a72b451a0ad37))
* **jessca:** 阻止歧义日期静默回退 ([a26a5be](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a26a5be8442425fef8856ac38e9f19857fde4204))
* **storage:** make result archive idempotent and availability-aware ([07afa6d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/07afa6da969b3b3c5cb842dac80d74e1fea13e12))
* 保留运行监控中继配置 ([5c13d4c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5c13d4cec6746ee6d185a5f9b291dbae7e7562ab))
* 修复用户监控跨租户目录 ([06dffcc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/06dffcc5bdef7804170ef930b6769e9d1ae9bee2))
* 向所有登录用户开放小助手绑定 ([19ca638](http://172.16.48.208:3001/luenthai-ai/TOS/commit/19ca638b06fae7307b7cfb61b6315c671f0504e8))

## [1.0.0-beta.3.196](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.195...v1.0.0-beta.3.196) (2026-08-29)

### 问题修复

* keep Beijing HTTP deploy passwordless ([c030de5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c030de5be5b69396550fdbfb43d37d396be2f458))

## [1.0.0-beta.3.195](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.194...v1.0.0-beta.3.195) (2026-08-29)

### 问题修复

* finish interrupted workbook diagnostics and automation contracts ([3acb62d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3acb62d761728e9a308f113689940bc2dec27037))

## [1.0.0-beta.3.194](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.193...v1.0.0-beta.3.194) (2026-08-29)

### 新增功能

* **automation:** 增加上传表格前置校验 ([f40d553](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f40d5538b7c611f13602b9cb2bc695cb5bf33d4d))
* **automation:** 新增 Proceed with Request 独立链路 ([824e71f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/824e71fba150b281e54cbb69186746bf11eba454))

### 问题修复

* **automation:** 修复 PO 发票重试幂等性 ([d533fa4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d533fa48eb21fe1fce679abbb6a41e937974718a))
* **automation:** 按设备组校验裕泰发票号 ([c1d9bbd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c1d9bbd694665ee2ac908d5629688c6017a32577))
* **automation:** 支持发票下载部分成功与失败项重试 ([6ab1367](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ab1367a0ed4f659ee6eb4c5b596309369828e22))
* **deploy:** 修复私有环境权限校验 ([3d4ca8a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3d4ca8a2d63ff80955367623d2f4a047e38c623f))
* **home:** 补齐 Excel 处理统计与失败归档 ([30bfd54](http://172.16.48.208:3001/luenthai-ai/TOS/commit/30bfd54aa0637230e93fad15f5ddd567feaf9a4f))
* **inspection-report:** 稳定长批次下载与归档 ([4e5400d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4e5400db8e3cac367b25b3aa6ecb87f56d3aaa9e))

## [1.0.0-beta.3.193](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.192...v1.0.0-beta.3.193) (2026-08-28)

### 问题修复

* 修复验货报告多工厂授权轮换 ([a7c1cbc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7c1cbcb9098147312e311d56f841e05f7420861))

## [1.0.0-beta.3.192](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.191...v1.0.0-beta.3.192) (2026-08-28)

### 问题修复

* **deploy:** 保留北京后端私有配置 ([edca180](http://172.16.48.208:3001/luenthai-ai/TOS/commit/edca1804d190b994023f77c05bf9bee96781bcdb))

## [1.0.0-beta.3.191](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.190...v1.0.0-beta.3.191) (2026-08-28)

### 问题修复

* **security:** 固定跨站归档服务身份 ([b3913a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b3913a9aa9e5b41333819d8fb571ac6f30f0f3c7))
* 修复验货报告归档元数据与可选监控 ([350abaf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/350abaf1bd8f033242120642502199efe6600b46))

## [1.0.0-beta.3.190](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.189...v1.0.0-beta.3.190) (2026-08-28)

### 问题修复

* **security:** 绑定跨站归档写入身份 ([9c7f4c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9c7f4c71fd0d7f1bddc296e18762c0d6183697dc))

## [1.0.0-beta.3.189](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.188...v1.0.0-beta.3.189) (2026-08-28)

### 问题修复

* 修复小助手更新后的会话与状态 ([a3dc0bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a3dc0bdada0ab6f0f2f813194e65b020cddc92b6))

## [1.0.0-beta.3.188](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.187...v1.0.0-beta.3.188) (2026-08-28)

### 问题修复

* **automation:** 修复本机定时任务签名密钥持久化 ([ab4054a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ab4054ab7ddbd5aef4b5a281e5270d60bb139e82))

## [1.0.0-beta.3.187](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.186...v1.0.0-beta.3.187) (2026-08-28)

### 新增功能

* 发布小助手 4.12 协议热更新 ([3dd8177](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3dd8177aa3a30d669580abc8671d47fe752dfd7b))

## [1.0.0-beta.3.186](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.185...v1.0.0-beta.3.186) (2026-08-27)

### 新增功能

* **release:** 统一代码注释与发布中文规范 ([d17d1a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d17d1a7b6088759d9c6d2997205009da9833ff7e))

## [1.0.0-beta.3.185](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.184...v1.0.0-beta.3.185) (2026-08-27)

### Features

* **storage:** secure cross-site process archive edge ([66caddd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66cadddda552d33b9f8cffc18923447b510d74ec))

## [1.0.0-beta.3.184](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.183...v1.0.0-beta.3.184) (2026-08-27)

### Bug Fixes

* 修复验货报告断点能力透传 ([dcf4f7b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dcf4f7b8e614d84f018e17136912f79e796e3c7a))

## [1.0.0-beta.3.183](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.182...v1.0.0-beta.3.183) (2026-08-27)

### Features

* 优化下载中心与 Ticket 工作台 ([5759583](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5759583633ede3352e51301aaebff890131ef57d))

## [1.0.0-beta.3.182](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.181...v1.0.0-beta.3.182) (2026-08-27)

### Bug Fixes

* 修复验货报告多工厂授权与验货人 ([ab156a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ab156a1cb12b657f9e94a27af772cc8c5ba46eaa))

## [1.0.0-beta.3.181](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.180...v1.0.0-beta.3.181) (2026-08-27)

### Features

* **backend:** mirror process artifacts to test storage ([a6c6aff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a6c6aff1e1e478b0d4f65b21bc0162ed2a8ee39d))

### Bug Fixes

* **release:** restore beta channel continuity ([a49cfbc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a49cfbcee9e263bd5fef14a582df1e0bd197b662))
* send Ticket email when AI is unavailable ([1c7d2ca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c7d2ca7c83b9fb3744c6035d8b9c4281b6d3557))
* 修复后端迁移所有权门禁 ([2603ff2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2603ff2e94d28a2e1759aac193a33e69cd37e05b))
* 修复验货报告断点归档鉴权 ([3a12450](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a12450d256eaf5236c6e6246e8c93f7977d1988))
* 更新可直接修复的依赖安全版本 ([6fdddf8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6fdddf8f7a26430e1537613ecb33b82a7dfe5670))
* 稳定 Windows 本地服务重启 ([0fd4552](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0fd45525b671e2c25adff56f06b68d42ebfa0790))
* 稳定 Windows 迁移隔离目录清理 ([e224c0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e224c0bb0e348915df2cf080fecbda2c8325bdaa))

## [1.0.0-beta.3.179](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.178...v1.0.0-beta.3.179) (2026-08-27)

### Features

* **backend:** mirror process artifacts to test storage ([a6c6aff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a6c6aff1e1e478b0d4f65b21bc0162ed2a8ee39d))
* 统一工作台设置与服务器发布产物 ([fb29f51](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fb29f513a684e01cca7e7add805f40fa86ac15d4))

### Bug Fixes

* expose exact installer routes at Beijing edge ([2cc5934](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2cc59344f479caa53e64e5f7825ea317db25ae70))
* secure Ticket scheduler result downloads ([6a47870](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6a47870117364d00b09ecf8ae4c25ed256bc070a))
* send Ticket email when AI is unavailable ([1c7d2ca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c7d2ca7c83b9fb3744c6035d8b9c4281b6d3557))
* 修复后端迁移所有权门禁 ([2603ff2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2603ff2e94d28a2e1759aac193a33e69cd37e05b))
* 完善本地环境和结果下载链路 ([83c7af6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83c7af6873765d69f09e9348157ab1ad2c938187))
* 更新可直接修复的依赖安全版本 ([6fdddf8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6fdddf8f7a26430e1537613ecb33b82a7dfe5670))
* 稳定 Windows 本地服务重启 ([0fd4552](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0fd45525b671e2c25adff56f06b68d42ebfa0790))
* 稳定 Windows 迁移隔离目录清理 ([e224c0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e224c0bb0e348915df2cf080fecbda2c8325bdaa))

## [1.0.0-beta.3.178](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.177...v1.0.0-beta.3.178) (2026-08-27)

### Bug Fixes

* 补齐 YUEN TAI 定时执行归档 ([7f7bf10](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7f7bf10127d8b169c3f139431fe9ceea8b9711e1))
* harden selective Beijing deployment ([c391fc5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c391fc5c032b7cde4ebe40e4b88b615c0d3f81b9))
* share Ticket scheduler within Jane workspace ([a8984d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a8984d272e85c59a0ed87e4798b44625bb91fcd9))
* validate Beijing deployment candidates safely ([a12745f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a12745fd6bbc0c5dc7b38f17c6cb0da39e5ed5f1))

## [1.0.0-beta.3.177](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.176...v1.0.0-beta.3.177) (2026-08-26)

### Bug Fixes

* share Ticket scheduler within Jane workspace ([036ff12](http://172.16.48.208:3001/luenthai-ai/TOS/commit/036ff12f29d4ff08483045003b2287ffffc3e5f5))

## [1.0.0-beta.3.176](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.175...v1.0.0-beta.3.176) (2026-08-26)

### Bug Fixes

* 重试 Gitea Release 同步竞态 ([84da59b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/84da59b173ef6b81802db21a7fe401234add1d5c))

## [1.0.0-beta.3.175](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.174...v1.0.0-beta.3.175) (2026-08-26)

### Features

* **cloud-drive:** initialize default user quota at 20GB ([9af35c9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9af35c95a91667b75858d6c78feed61c0db2ed2b))
* 打包服务器无中断发布工具 ([bb2640b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bb2640bc108eb763df67311c630c6d3291b300fa))
* 接入服务器无中断发布状态机 ([92925b1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92925b1461b7fb02ca63bbb32fca579aa296da7e))
* 添加无中断发布 Nginx 接入 ([0b150a6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0b150a6cbda4ba16c5d49ef797b7d3f1f061ceb5))
* 添加无中断发布安全原语 ([8a7c948](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a7c9485227cf96e34403501557f8724a29661ee))

### Bug Fixes

* 保留 Identity 运行镜像参数 ([0362367](http://172.16.48.208:3001/luenthai-ai/TOS/commit/036236773dda3a191fc6f23c7be71ee7194816a2))
* 修复 iPlex 公式单价读取 ([ae4859f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ae4859f8abdd95618c186e78de79db19e6156175))
* 修复 TC INV 日期字段映射 ([f5dc690](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f5dc6908b5902bca4552acbe79d1ea00aeb2c4ad))
* 修复云盘通知与自动化断点鉴权 ([6d44280](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6d4428055ddf9dd320426da779eaad7f4daa10fc))
* 修复处理结果下载失败 ([e264364](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e264364fed1bccdfc28b0188ef2af5cc5ded5eb3))
* 实现身份服务无中断切换 ([2b53234](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2b532341ad763eaa36febf37f2c688f4e1091b70))
* 扩展身份服务无中断上游 ([c44cceb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c44cceb67fd56a8443cb4a7c524cc46a205c6f4d))
* 按构建引用解析灰度镜像 ([1413d76](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1413d760d98dacc48bca7de5ec6cdc3285363cbf))
* 支持旧无中断配置升级 ([6fe2ff5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6fe2ff596f73203b2cb584271d4c478370ccac7f))
* 支持离线 Identity 运行镜像 ([2f20ea0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2f20ea0eec313794760621643ce066350f86c646))
* 补齐北京身份服务部署覆盖层 ([f6a93e1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f6a93e1bd1cec041951147a0b6286723e7062080))
* 补齐本地定时任务原产地开关 ([5ed4aa0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed4aa065d9a462039af85dc1d2ef900780f2195))
* 避免身份上游非法 Host ([5f9ff6b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5f9ff6b6bfecc3c9f5bb0aa378ea7b1ff69cdaee))
* 隔离发布测试环境变量 ([bef7250](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bef72505f75ebd92ce33071c6da3f9372a274f03))

## [1.0.0-beta.3.174](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.173...v1.0.0-beta.3.174) (2026-08-24)

### Bug Fixes

* 保留 Eric 核对实例分派 ([988b3c2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/988b3c23598de95c33d5fc9cd521ea76ce38ecf3))
* 加固跨项目质量门禁 ([d8e3069](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d8e3069f8b2156d80a5fcc8b41d70f496faa4a37))
* 恢复 Eric 文件处理实例分派 ([830c880](http://172.16.48.208:3001/luenthai-ai/TOS/commit/830c880c165a14ecc364258d0e061596c4443431))

## [1.0.0-beta.3.173](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.172...v1.0.0-beta.3.173) (2026-08-24)

### Bug Fixes

* **automation:** persist released checkpoint and concurrency updates ([6cfaf50](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6cfaf50e7598df94b7f74d84ca77919af6a74cee))
* **identity:** reuse Beijing Ticket SMTP relay ([c50de3e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c50de3ecbe1a903d1c35b709643b8394b2ae0475))

## [1.0.0-beta.3.172](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.171...v1.0.0-beta.3.172) (2026-08-24)

### Bug Fixes

* resolve backend image in multi-service deploys ([ebe34bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ebe34bb004b500014cc1a17bd63d3251808ff35d))

## [1.0.0-beta.3.171](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.170...v1.0.0-beta.3.171) (2026-08-24)

### Bug Fixes

* preserve Beijing shared services during full deploy ([a6db7d9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a6db7d97b95111c861bd06e96a5736edd34a1204))

## [1.0.0-beta.3.170](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.169...v1.0.0-beta.3.170) (2026-08-24)

### Bug Fixes

* preserve dynamic Beijing account count during deploy ([ad2ca35](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ad2ca354aa94a07fce9893c3fce3036db0e2be9b))
* restore Beijing automation updates and avatar storage ([c77dde9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c77dde9849ddec8368db18f77062f118cf09b170))

## [1.0.0-beta.3.169](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.168...v1.0.0-beta.3.169) (2026-08-24)

### Bug Fixes

* 信任北京双入口来源 ([06a2808](http://172.16.48.208:3001/luenthai-ai/TOS/commit/06a28087ce4d3b26b53f49030a6eb9f6f2e3200c))
* 统一修复受保护写请求鉴权 ([cf3c73b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cf3c73bcc521612d74731e427ac46c42d2cf2e16))

## [1.0.0-beta.3.168](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.167...v1.0.0-beta.3.168) (2026-08-24)

### Bug Fixes

* 恢复管理员查看旧版业务数据 ([dcb9fff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dcb9fff0710855a3bc9d69e7150d0b6fee374a2e))

## [1.0.0-beta.3.167](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.166...v1.0.0-beta.3.167) (2026-08-24)

### Features

* complete local automation scheduling and report workflows ([af86404](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af86404db5696da18d5860ad90340ecb4fe09f5d))
* integrate Cloudreve with TOS identity edge ([e43f113](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e43f1136ba83ec64aed15d6a7a28ca4b700b887d))
* 添加后端持久化迁移工具 ([d054271](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d0542713ba9276320df2da7da57fdd8ca529a8ee))
* 集成身份控制面、运行监控与共享云盘协作 ([36dfddf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/36dfddf868917317784f0f466cb195402542eb00))

### Bug Fixes

* add Beijing HTTP deploy shortcuts ([497c914](http://172.16.48.208:3001/luenthai-ai/TOS/commit/497c9146811a8d52af48e88d9fb3eae45fda95a8))
* allow Beijing backend data migration ([07f4194](http://172.16.48.208:3001/luenthai-ai/TOS/commit/07f4194da767dfa27c151d3416c4782318826a3a))
* allow optional DRCs for provide feedback accept ([e4d182e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4d182ef9bce113354654a6beafe5c75f9452075))
* build prebuilt identity image offline ([1cbb692](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1cbb692e2803be082ff8a21a548f806379377f9b))
* **ci:** 修复 NodeSource npm 依赖冲突 ([3d609d5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3d609d553923385e18dba17ee2580f7e8f195600))
* expose Cloudreve release health probe ([47b1bda](http://172.16.48.208:3001/luenthai-ai/TOS/commit/47b1bdad075450d026dc82ed509e23cbf1531040))
* harden Beijing integrated identity deployment ([f62d5ac](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f62d5acee391fe233f050c61c27343b1ca6a9a87))
* include Cloudreve SSO scripts in server package ([e3426c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3426c37cd3812691a5940296bcf60de7ae1870c))
* require DRCs for provide feedback accept ([21303ad](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21303adbb0f2d4e644d577710bc8fb44d89233ab))
* **shipping:** 修复 PDF 核对产物丢失与重复误判 ([23f945b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/23f945b8154e7cb5d1d76c63e710866b9a8d7498))
* support backend persistence compose overlay ([553e07c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/553e07cb7cf32313b0b66ea4b8676d6129952151))
* support private identity compose deployment ([1ce93e3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ce93e3a840e08a5580347bea88f370241480d39))
* support scheduled automations without Excel ([c600f40](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c600f4074003a2669f4c69f56f2a1bbe4f739f5a))
* validate merged persistence compose config ([ff41966](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ff419668431d14cecddae6313b6da50fd2143952))
* 修复自动化模块热更新地址校验 ([d42d918](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d42d91862a4e682b8246cb680be07a90fa23d0c8))
* 兼容生产迁移器 sudo Docker ([1af9baa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1af9baae11e202766cb86b957546eb7a9b4e0568))
* 回退测试服务器持久化部署门禁 ([093ef22](http://172.16.48.208:3001/luenthai-ai/TOS/commit/093ef22f027308d784cc7496d1060435c3c26e7e))
* 校验服务器后端持久化挂载 ([dd7933d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dd7933df9f56b38d3c3a1a62489015ee8e798fa3))

## [1.0.0-beta.3.166](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.165...v1.0.0-beta.3.166) (2026-08-21)

### Reverts

* Revert "fix: 打包时展开 pnpm 依赖链接" ([0a6a48b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0a6a48b69397163b6f5370c06702ad4246eae9ae))

## [1.0.0-beta.3.165](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.164...v1.0.0-beta.3.165) (2026-08-21)

### Bug Fixes

* 打包时展开 pnpm 依赖链接 ([f2d1fbb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2d1fbb0e5f89d194ffe3c504276f406568d96fd))

## [1.0.0-beta.3.164](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.163...v1.0.0-beta.3.164) (2026-08-21)

### Features

* 新增本机浏览器自动化定时任务 ([5a6f01b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5a6f01b2b1f493a58f6766bc7ec5fb732426aaf9))

### Bug Fixes

* 补充定时任务本机请求边界 ([c348fbc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c348fbce284f68be86aa353ce25e48e285b781d5))

## [1.0.0-beta.3.163](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.162...v1.0.0-beta.3.163) (2026-08-21)

### Bug Fixes

* 修复 TC INV 多明细汇总区错位 ([df8d27f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/df8d27f751b97399209d43b99207c95f4cdab410))
* 补齐验货报告筛选文案翻译 ([7876430](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7876430a8172a1d20cbecfdc6f8bf2436b87b85d))

## [1.0.0-beta.3.162](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.161...v1.0.0-beta.3.162) (2026-08-20)

### Bug Fixes

* 允许只读分析安全返回普通文本 ([35cc752](http://172.16.48.208:3001/luenthai-ai/TOS/commit/35cc752879998411e3a4ab521c5de3d8640cd670))
* 持久化服务器 Agent 运行数据 ([0cc069f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0cc069f22361ed0f33b849f6acc2bb2a88f0265c))
* 校验 Agent 数据持久化挂载 ([5118b02](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5118b02aa34031ee3fe7d316f555c2dd67adc5e0))
* 规范化 Agent 数据持久化路径 ([9de73b8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9de73b8178276f6a224daf3baf60e74813f443e3))

## [1.0.0-beta.3.161](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.160...v1.0.0-beta.3.161) (2026-08-20)

### Bug Fixes

* 修复 TOS Agent 附件只读分析调用 ([5392a58](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5392a58e1e6d4415e492638f315aee6681a73d98))

## [1.0.0-beta.3.160](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.159...v1.0.0-beta.3.160) (2026-08-20)

### Bug Fixes

* 强制Agent返回受控模型动作 ([635f9ce](http://172.16.48.208:3001/luenthai-ai/TOS/commit/635f9ce0c9c384d8de691e36a33f671065fe5f08))

## [1.0.0-beta.3.159](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.158...v1.0.0-beta.3.159) (2026-08-20)

### Features

* 按配置创建TOS Agent模型网关 ([edd364d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/edd364d7dcbf097b4e7b3ae21d7b73d7d2b95867))
* 支持OpenAI兼容模型接口 ([2b15aeb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2b15aeba656d4551725f4c53e83610117c23ee3e))
* 添加TOS Agent模型提供方配置 ([1afe22b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1afe22b9264e75ec9302309be19055fa2f5a7b1c))

### Bug Fixes

* 关联Agent多轮工具调用 ([1c2a7af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c2a7af18ff4bb39482d3b6db462a20d16659a85))
* 加固Agent模型地址解码校验 ([ee93832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee93832df4d457f1bba15111265b53d77d04d8a0))

## [1.0.0-beta.3.158](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.157...v1.0.0-beta.3.158) (2026-08-20)

### Bug Fixes

* 兼容不同所有者的服务器部署文件 ([6034015](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6034015832a15324b67130761119a881bf347d93))

## [1.0.0-beta.3.157](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.156...v1.0.0-beta.3.157) (2026-08-20)

### Bug Fixes

* 修复北京部署脚本兼容性 ([7a12842](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a12842470c221f36f7f13352599cfd62159eda2))
* 修复发布记录同步令牌配置 ([0895bfd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0895bfdc72fd468ff3bd548ee7d28e7e1aa05449))
* 稳定北京部署 PowerShell 入口 ([3cc4175](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3cc41758f514a21f7648ef4210346d0e77d2e472))
* 避免端点防护删除部署脚本 ([dbcc82d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dbcc82dc2dde221aed0f03e59f82f1f34e1e3662))

## [1.0.0-beta.3.156](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.155...v1.0.0-beta.3.156) (2026-08-20)

### Bug Fixes

* 修复首批质量门禁问题 ([ae39837](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ae39837272b12bf1e25c5bde4f8947f3dd65db8d))

## [1.0.0-beta.3.155](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.154...v1.0.0-beta.3.155) (2026-08-19)

### Features

* 完善 OC 表格编辑与汇总 ([7603e54](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7603e54eb3a250dc22497675118afa16c2eb8e3c))

## [1.0.0-beta.3.154](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.153...v1.0.0-beta.3.154) (2026-08-19)

### Bug Fixes

* 修复自动化模块热更新地址校验 ([a1400d6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a1400d6da382d979e3e116bb28edf4eeaa76d3b4))

## [1.0.0-beta.3.153](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.152...v1.0.0-beta.3.153) (2026-08-19)

### Bug Fixes

* 兼容 iPlex 汇总表新字段标题 ([1808b1f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1808b1fe063dca69d576592d5446910695a97482))
* 增强Agent模型请求瞬时故障重试 ([782f878](http://172.16.48.208:3001/luenthai-ai/TOS/commit/782f878d83bf9a53a5c2258649d3c230aa4fb7e9))

## [1.0.0-beta.3.152](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.151...v1.0.0-beta.3.152) (2026-08-19)

### Bug Fixes

* **n8n:** use Task Center page for decision reads ([baf5c5b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/baf5c5bf428626c210dbd1d1b7248ad09170c408))

## [1.0.0-beta.3.151](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.150...v1.0.0-beta.3.151) (2026-08-19)

### Bug Fixes

* **n8n:** split decision head and item requests ([59da314](http://172.16.48.208:3001/luenthai-ai/TOS/commit/59da3147304a4d1f28270d6260f3c5705c836492))

## [1.0.0-beta.3.150](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.149...v1.0.0-beta.3.150) (2026-08-19)

### Bug Fixes

* **n8n:** reserve OData budget for context retry ([7a28821](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a288218015b88abceb63815d0ad25060c75e554))

## [1.0.0-beta.3.149](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.148...v1.0.0-beta.3.149) (2026-08-19)

### Bug Fixes

* **ticket-owner:** run fallback in authenticated app shell ([2f4575e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2f4575e1dc1d786b5593cc7d47682bacf3737199))

## [1.0.0-beta.3.148](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.147...v1.0.0-beta.3.148) (2026-08-19)

### Bug Fixes

* **ticket-owner:** pass request origin into page fetch ([6627410](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66274100bd74ca90ade4646255e71c5c3a3d738c))

## [1.0.0-beta.3.147](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.146...v1.0.0-beta.3.147) (2026-08-19)

### Bug Fixes

* **ticket-owner:** fall back from stalled server requests ([415b6d9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/415b6d92e113f044468a32a30936510bbe3ba24e))

## [1.0.0-beta.3.146](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.145...v1.0.0-beta.3.146) (2026-08-19)

### Bug Fixes

* 统一 TOS Agent 服务器后端 ([152ae8b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/152ae8bf2011e25582c51815ef07f218ff6f17e9))

## [1.0.0-beta.3.145](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.144...v1.0.0-beta.3.145) (2026-08-19)

### Bug Fixes

* 兼容 iPlex 汇总表 PO Number 字段 ([46612bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/46612bdbf5ea2dd26c36f4a9a721577ef34d3cfb))

## [1.0.0-beta.3.144](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.143...v1.0.0-beta.3.144) (2026-08-18)

### Features

* 优化 TOS Agent 回答展示 ([b70c40a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b70c40a4dfba82668b419f21d794f511f441e2f7))

## [1.0.0-beta.3.143](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.142...v1.0.0-beta.3.143) (2026-08-18)

### Features

* 添加 Delay Report 数据台账 ([cec2b90](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cec2b9022fcf444e57686f7bacaca06dfc38442f))
* 添加Jane成品表核对功能 ([ecd7079](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ecd707936f482655ea7ea345606d8dd856efa3ad))

## [1.0.0-beta.3.142](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.141...v1.0.0-beta.3.142) (2026-08-17)

### Features

* 添加Jessca Agent前端模型 ([2d3b388](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2d3b3886bd6ef60817348c6b44b9fd14547175d1))
* 添加Jessca Agent模型网关 ([0b3677d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0b3677df472236fd5c565be2a22a76272e9ff6ce))
* 添加Jessca Agent确认状态机 ([668cc9f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/668cc9f3e6975349122f8cd7b5c607e772dffc59))
* 添加Jessca Agent试点页面 ([560f1c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/560f1c324e546890da20d74374029a58d1eeb89c))
* 添加Jessca Agent输入规划 ([d8d5d5b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d8d5d5b403ccf4bf63b09561bc24be1e3f913b1f))
* 添加Jessca本地Agent API ([ee5222b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee5222bd11a31eac3f85c44f57d300411956c7e4))
* 添加受监督TOS Agent工作台 ([5db4db8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5db4db82a423fd55e5e675904879b61a194318b7))

### Bug Fixes

* **ci:** 跳过Electron二进制下载 ([146e0a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/146e0a93df868c510293657cfb57ae8f5c960313))
* **ci:** 避免NodeSource npm依赖冲突 ([ecb3704](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ecb37045816c216bc3aa788a8804ba8a23a60fc5))
* **shipping:** 禁止自动点击 Approve ([bb589da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bb589da71c1978e2e1bec4bcd900ed18ef38a291))
* **tc-inv:** 重试未完成的 PageResolver 跳转 ([bff5763](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bff5763bd8750b56d6bbd0cabf670061cc720f18))
* **tc-inv:** 隔离并稳定 Infor Nexus 批量执行 ([6ea7765](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ea776512501c0f45f3f7a11e1b00aefd5d90b6f))
* 修复Jessca Agent恢复竞态 ([7fc6132](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fc6132c66e72975fecac52506d411e007b3486e))
* 修复Jessca Agent确认输出目录 ([f25d70f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f25d70f843d40fc6664587cf22899340ebdb0ffc))
* 修正Jessca Agent评估边界 ([2809732](http://172.16.48.208:3001/luenthai-ai/TOS/commit/28097320446ab9b48123f20de62326a498266d67))
* 加固Jessca Agent路径扫描 ([9167bc6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9167bc6fcf0ddb8529619d14f0f206e322b69e0c))
* 处理Jessca Agent模型地址标点 ([d66aa55](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d66aa551b40f2a7f9fd9d2ee7bfd41a8781e5063))
* 完善Jessca Agent前端状态续接 ([b4b7ef5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b4b7ef5c301ad8e93278e197fda1e221e9b949a9))
* 完善Jessca Agent生命周期契约 ([74ac463](http://172.16.48.208:3001/luenthai-ai/TOS/commit/74ac46306f5cb8f8e10c43b0fb86e4ace59d565f))
* 完善Jessca Agent真实模型规划协议 ([f68db01](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f68db0127340b3156f399ec880057903e0a6dcb0))
* 完善Jessca Agent规划失败回退 ([368cd4f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/368cd4f477ccd8e73bcf2f8834e659c7f6aa62d9))
* 完善Jessca Agent解析异常边界 ([7a66f81](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a66f8184e21369536d0264a1da763532f48fded))
* 完善Jessca Agent集成边界 ([b85bf47](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b85bf47e95cf56fff9c2797568860f65fb60a8de))
* 完善Jessca Agent页面交互状态 ([be90626](http://172.16.48.208:3001/luenthai-ai/TOS/commit/be9062619dac3362291540289d0d37c821692ddb))
* 完善Jessca执行日志脱敏 ([857924b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/857924bccffe7f2cb11a94858fc31f7aa068f763))
* 恢复Jessca结果下载兼容 ([bc6c832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bc6c832ae49168e97864dfe18d3cdc0bbe35ba87))
* 收口Jessca Agent中断状态 ([b9d2fa5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b9d2fa5a67fd6319827ed572e3ca68092da91bcb))
* 收紧Jessca Agent公开错误边界 ([639c00f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/639c00f0c92ce42665f449b4a0d15ac282428a3c))
* 收紧Jessca Agent前端确认凭据 ([58c5e5d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/58c5e5dc57506509663ed6f09f3471efe18c1dec))
* 收紧Jessca Agent规划修复边界 ([97a42c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97a42c132d2ea0794755ce21019bb1eab8787169))
* 收紧Jessca Agent输入规划边界 ([afede99](http://172.16.48.208:3001/luenthai-ai/TOS/commit/afede99ddb6d7c744a813ebc73fed67767b58cd7))
* 收紧Jessca执行结果边界 ([318c6ba](http://172.16.48.208:3001/luenthai-ai/TOS/commit/318c6ba6c44d43241880ae0dbb59f84f8d995e61))
* 收紧Jessca路径脱敏匹配 ([270c3d8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/270c3d8dddaccc4bac0c41b91e559cc944079fcb))
* 脱敏 Jessca Agent 模型错误日志 ([7b71904](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7b71904220721fe44300800702fe2999bc333d4c))
* 锁定Jessca Agent规划失败状态 ([34af4a2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/34af4a20cd1f67450576f2e2127256bd8092797e))
* 阻止Jessca Agent缺失输入确认 ([fec5495](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fec5495f6cfdebdfa2292dcf84392e736bccbce4))

### Performance Improvements

* 精简Jessca Agent规划上下文 ([7fb5454](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fb54543fce3cfc10bc6204740165c9493740077))

## [1.0.0-beta.3.141](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.140...v1.0.0-beta.3.141) (2026-08-13)

### Features

* append shipping reconciliation to final workbook ([aed09e0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/aed09e06e3928490446dd1de18f24132b7a4f1b0))

## [1.0.0-beta.3.140](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.139...v1.0.0-beta.3.140) (2026-08-12)

### Features

* 提升通用Excel模板映射可靠性 ([a02f139](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a02f139953c29eb2d7914310d00c81dcd1b52870))

### Bug Fixes

* **ci:** 等待自动化清理资源关闭 ([85822d8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/85822d8e1449c12e3baee7ddcada20aa3f11f293))
* **shipping:** 修复 PDF 核对产物丢失与重复误判 ([a3e7543](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a3e7543ea3c5dacc498b175ef2b619a109593b10))
* 对齐发布提示版本 ([68160cc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/68160ccd887fc49279ad8985291fa32f8aa98e0a))

## [1.0.0-beta.3.139](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.138...v1.0.0-beta.3.139) (2026-08-12)

### Bug Fixes

* **n8n:** retry replaced Microsoft login input ([ae0b348](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ae0b3480205772c6c499261a2bedd16607cb3f86))

## [1.0.0-beta.3.138](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.137...v1.0.0-beta.3.138) (2026-08-11)

### Bug Fixes

* 回写 Eric Size Breakdown 运输方式 ([78f9e5b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/78f9e5b67b4b65f7c6292cf53b8715ab8702dbb4))
* 建立 Eric 运输方式权威索引 ([6c2dc61](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6c2dc6148d2ea3fbf0ad4b5e4cd4dacaa078733e))

## [1.0.0-beta.3.137](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.136...v1.0.0-beta.3.137) (2026-08-11)

### Bug Fixes

* 根治 Jessca 发票身份配组 ([0cc0606](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0cc0606520463cde98f02e7f3041a6c090cca9f4))

## [1.0.0-beta.3.136](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.135...v1.0.0-beta.3.136) (2026-08-11)

### Bug Fixes

* 修复智利FTA产地证抓取 ([5ac5f1b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ac5f1bcff13e219b78c900758665c87bc96272d))

## [1.0.0-beta.3.135](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.134...v1.0.0-beta.3.135) (2026-08-11)

### Bug Fixes

* 修复 Eric 对账运输方式输出规则 ([7a771ec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a771ecc2e52d167f13157a9faa874a451d36852))

## [1.0.0-beta.3.134](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.133...v1.0.0-beta.3.134) (2026-08-11)

### Bug Fixes

* 优化 Jason Result Set lookup 提醒 ([4a60b49](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4a60b4980e1d5a116daf24ff3e033004ee4e87b9))
* 修复 hybrid 共享数据接口分流 ([44245d8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/44245d83c1251eec73af61453518b435a554fb70))

## [1.0.0-beta.3.133](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.132...v1.0.0-beta.3.133) (2026-08-11)

### Bug Fixes

* 修复 Jason Result Set Bulk GPS 漏单 ([dd85c35](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dd85c35834a8ab2cd181687df118f452562cf4af))

## [1.0.0-beta.3.132](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.131...v1.0.0-beta.3.132) (2026-08-10)

### Features

* 完善 OC Available 展示和自动刷新 ([d212804](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d2128040e2497accf62f81afa8c9ede54022dd56))
* 按季节和实际 Pack 计算 OC ([3f4870c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3f4870c2c2cf4f3fbe19a89739124966f1045106))
* 支持 All Styles 批量编辑和多选筛选 ([e2e7c88](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e2e7c88d7707228f33c2ad5f3a312bcf08bd62d6))
* 支持 Factory OC 按月份批量维护 ([2f5e072](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2f5e072d9585b8c61f0fdf474c3f00b371cb90d9))
* 添加 Database 工厂管理页面 ([436c220](http://172.16.48.208:3001/luenthai-ai/TOS/commit/436c220d0258c4da443a071853ea7ce4b8eac86e))
* 添加 OC 前端批量编辑基础能力 ([480bd23](http://172.16.48.208:3001/luenthai-ai/TOS/commit/480bd23f1e0db2dbfda8020f7dcb45752c260481))
* 添加 OC 工厂主数据 API ([2ce3086](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2ce3086848b3888388541790895e7e96a5a9b1e2))
* 添加 OC 工厂主数据与版本表迁移 ([b2f3dd5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b2f3dd5ea6cabb31da0ff17cc0158bd9f7d7fe13))
* 添加 OC 批量状态与自动刷新接口 ([88fb030](http://172.16.48.208:3001/luenthai-ai/TOS/commit/88fb030d89d2e11d14b844b35f19238274f9f434))
* 添加 OC 批量编辑事务接口 ([d25094a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d25094a71d774f04ce2d73116abc8f6b6f0c7f22))

### Bug Fixes

* 保持 OC revision 单调恢复 ([21cd8df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21cd8dfc3c189e5ade9206fc841c2ed67d17910d))
* 修正 OC 筛选工厂排序查询 ([ed9d3cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed9d3cbcb4ddc6c41a59c5bdd6c2fe847ff49af6))
* 修正空 FC 的跨期映射 ([6da5292](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6da5292123910ff64b0446c66fcf4f49f1f463e3))
* 加固 All Styles 批量编辑状态 ([4530e62](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4530e627e1419a50f9687984fc77323e6867bdff))
* 加固 Factory OC 全局冲突与排序 ([4c4ed2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4c4ed2c965bca9fa6834f2d3f4dbb4c8726458ac))
* 加固 OC Available 状态与轮询 ([90d2d12](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90d2d12bfb080cb6e17b27aac6cba420c5043d86))
* 区分 OC 已观察与已同步版本 ([6a4040d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6a4040d298b5fffc29646d2fefb849d6d31d07c2))
* 原子刷新 OC Available 查询状态 ([1eb37d8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1eb37d8e44919b8335fd9831dfdd9bb0bfbd0a37))
* 完善 OC 工厂主数据迁移 ([c64114e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c64114e79793e0e00ad0364f6ec94bc144f8a08c))
* 对齐 OC 前端与后端契约 ([7928ee2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7928ee2977c47c2156db2336bb6162d6004ae76c))
* 拒绝重复 OC 状态覆盖单元格 ([c0e923e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c0e923e99578bda8ef3a4825a812c39167a6eaf3))
* 收紧 OC revision 健康授权 ([4229ea6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4229ea6849257b9980b44fb49918dddb2e50ef63))
* 收紧 OC 批量维护一致性 ([2eda6c2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2eda6c2a83471a635930df238bc67037df60604c))
* 收紧 OC 查询类型契约 ([d1dedae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d1dedaebda2a591372b52c66eb5737767cb10967))
* 消除 All Styles 批量编辑竞态 ([0f41425](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f41425c58b5b616fb7f0e7eba12dea27e8091a4))
* 稳定工厂管理页面异步交互 ([4d235c9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4d235c9c41f97e8d7861ee5ebbadd824f55e6b4b))
* 统一 OC 汇总与导出排序 ([a155ba7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a155ba76a0158c0b6b3e4fbddf2dae307c86a713))

## [1.0.0-beta.3.131](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.130...v1.0.0-beta.3.131) (2026-08-10)

### Features

* **oc:** 增加工厂目录动态维护与可见列汇总 ([012f222](http://172.16.48.208:3001/luenthai-ai/TOS/commit/012f222d6a79dc2790de221cfc8d8aa384d90e70))

### Bug Fixes

* **ticket-owner:** enrich n8n direct rows from auxiliary tables ([5fc6705](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5fc67053b4017c7605f5b78990789bbb79cf0c6a))
* **ticket:** 优化定时任务布局与历史加载性能 ([d1b5d55](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d1b5d554c1c0986a9d134abe2f90d6b4e77c2d9b))
* **ticket:** 对齐定时任务面板底部 ([c5b7830](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5b783053312155037708962819554d0ee3d9005))
* **ticket:** 防止定时任务底部操作区裁切 ([d537aec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d537aec8898830db1181d8c45b3f309bc78ad2b4))

## [1.0.0-beta.3.130](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.129...v1.0.0-beta.3.130) (2026-08-10)

### Bug Fixes

* **oc:** 保持工作簿全屏并启用缩放 ([de8120f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/de8120f6927c3e63065c1c00d81271ddf16d0814))

## [1.0.0-beta.3.129](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.128...v1.0.0-beta.3.129) (2026-08-10)

### Features

* **oc:** 完善产能工作簿与可用量核算 ([30f4e4d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/30f4e4d66c66e625eaeda9a1df97c3b9e59facda))

### Bug Fixes

* **ticket-owner:** 修复定时辅助表补全 ([a6a07d0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a6a07d02f3002eee82d22972bc36868cb3365e19))

## [1.0.0-beta.3.128](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.127...v1.0.0-beta.3.128) (2026-08-10)

## [1.0.0-beta.3.127](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.126...v1.0.0-beta.3.127) (2026-08-10)

### Features

* 整合 Shipping 最终结果与 PDF 自动核对 ([1ffb7fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ffb7fc824f6d4381682648373cc7892deaa9504))
* 更新 TOS 品牌与人物导航 ([110ff69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/110ff698b929eb6f46bdb388947e557353fbe536))

## [1.0.0-beta.3.126](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.125...v1.0.0-beta.3.126) (2026-08-10)

### Features

* 增加 TCINV Validate 报错识别和请求链路 ([0b64bb3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0b64bb33aeb3af8b9044632e126a27146f711210))
* 支持定时任务复用辅助表 ([e3528da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3528daba06e75ab66e95cc7e7bfe291fff89a96))

### Bug Fixes

* 修复下载中心详情弹窗遮罩层级 ([c3840ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c3840edb487d60bf9687cae2bbdcac8cf2e366e3))
* 让定时任务卡片铺满列表区域 ([097b363](http://172.16.48.208:3001/luenthai-ai/TOS/commit/097b363a327dfd0ecbd7e98fa076d578d3386453))

## [1.0.0-beta.3.125](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.124...v1.0.0-beta.3.125) (2026-08-08)

### Features

* 精简 PDF 核对结果表 ([230bcb8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/230bcb8daa077fe1138e3fb2ef1bd6bfa081b7d5))

### Bug Fixes

* 加固 Released Bulk 失败行保存保护 ([c5b9a47](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5b9a4744207d05ea1036e9f13b7e80fe6d35fea))

## [1.0.0-beta.3.124](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.123...v1.0.0-beta.3.124) (2026-08-07)

### Bug Fixes

* 避免C类按Factory误补款号 ([8caaa2d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8caaa2dd22854422365269e4fe920e14c92d36c7))

## [1.0.0-beta.3.123](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.122...v1.0.0-beta.3.123) (2026-08-07)

### Features

* **sap-btp:** 支持 Provide Feedback Accept ([1a1ee4a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a1ee4adad780c4ef39f8db7c504eae776c6edb5))
* **shipping:** 新增 PDF 结果核对 ([a215921](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a215921413f6a59d53bf09ee9600ba04851932f1))
* 合并通用Excel智能匹配改进 ([57e8143](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57e81439e5d6a136ac0b94277eee5db97c3a9311))
* 改进通用Excel智能匹配 ([afb8d88](http://172.16.48.208:3001/luenthai-ai/TOS/commit/afb8d88f3e7dfb1d310e4f0655ab9b7687ca2ab3))

## [1.0.0-beta.3.122](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.121...v1.0.0-beta.3.122) (2026-08-07)

### Bug Fixes

* **ticket:** 完整归档 Transport Mode Change 字段 ([b53cdc0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b53cdc025c157606c3b880701a9440e0b3286944))
* **ticket:** 导出 Transport 评论并保留补全字段 ([2d2ec2b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2d2ec2ba3b499ae456de046c3310043d7c754d43))

## [1.0.0-beta.3.121](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.120...v1.0.0-beta.3.121) (2026-08-07)

### Bug Fixes

* **ticket:** 保持 n8n 六并发采集 ([9fe7b28](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9fe7b28d6665badef4832f2561713f6fa3dbf9b9))

## [1.0.0-beta.3.120](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.119...v1.0.0-beta.3.120) (2026-08-07)

### Features

* **ticket:** 支持 Transport Mode Change 归属采集 ([b0436b5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b0436b560add0ddde65e5f31d8601cc1cd7bab93))

## [1.0.0-beta.3.119](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.118...v1.0.0-beta.3.119) (2026-08-07)

### Bug Fixes

* 保护北京部署本地临时脚本清理 ([fc578b5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fc578b5d24176f88b87f02634e758bd16eb43cc0))
* 保持北京部署 wrapper stdin 打开 ([bec9bff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bec9bffc43ddbaa9b94dc278b348050817cca282))
* 修复北京部署脚本传输失败 ([0621019](http://172.16.48.208:3001/luenthai-ai/TOS/commit/06210193222b1dfe5b4d19f7bf49cdca59589ad8))
* 修复北京部署远端脚本执行 ([ff637ab](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ff637ab733b47633d470c2b7db0af322b648135c))
* 通过 Node wrapper 运行北京部署 ([625f731](http://172.16.48.208:3001/luenthai-ai/TOS/commit/625f7310905d3d6c71b89593638696bb6ecb1319))
* 避免北京部署清理本地运行脚本 ([ee9fef6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee9fef61535465b80a0022c7bd5cea03070bd424))
* 防止北京部署 ssh 消费 stdin ([261d9f6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/261d9f6739c159c5f4af9ec3fa8b9dc3abbab477))

## [1.0.0-beta.3.118](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.117...v1.0.0-beta.3.118) (2026-08-07)

### Features

* 添加 OC Available 产能管理 ([08fc624](http://172.16.48.208:3001/luenthai-ai/TOS/commit/08fc624e6a813528936d6872b1ced0bbae4d9689))

## [1.0.0-beta.3.117](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.116...v1.0.0-beta.3.117) (2026-08-07)

### Bug Fixes

* **n8n:** SAP 500 时降级读取 Early Hold 字段 ([39863e8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/39863e8c6490b32a404d335d6c271d0196589245))

## [1.0.0-beta.3.116](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.115...v1.0.0-beta.3.116) (2026-08-06)

### Bug Fixes

* **n8n:** 兼容旧镜像补齐 Early Hold 多 PO 字段 ([4aca315](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4aca3157b499ae9f11d6a2f580d94deee32e1b4a))
* **ticket:** 补齐 Early Hold 同 Case 多 PO 字段 ([86c758a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86c758a4ab1e228bb690a93242ac435a2bcf17d7))

## [1.0.0-beta.3.115](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.114...v1.0.0-beta.3.115) (2026-08-06)

### Bug Fixes

* **ticket-owner:** restore request routing and comments ([a095104](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a09510462822e9f9fe99ba710fa18ca6c51aeb6a))

## [1.0.0-beta.3.114](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.113...v1.0.0-beta.3.114) (2026-08-06)

### Bug Fixes

* **ticket:** 映射 Early Hold 业务字段 ([35d9257](http://172.16.48.208:3001/luenthai-ai/TOS/commit/35d9257ef4fc23851ad05547f0c203c629235ee6))

## [1.0.0-beta.3.113](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.112...v1.0.0-beta.3.113) (2026-08-06)

### Bug Fixes

* **n8n:** 使用浏览器上下文请求 Ticket 数据 ([1be57cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1be57cb37986973a9cf710c2332108ce1a86d57a))

## [1.0.0-beta.3.112](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.111...v1.0.0-beta.3.112) (2026-08-06)

### Bug Fixes

* **n8n:** 重试 Ticket 业务字段请求 ([b300d7d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b300d7de099938d8e432ed6e94eedb8f61ed4617))

## [1.0.0-beta.3.111](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.110...v1.0.0-beta.3.111) (2026-08-06)

### Bug Fixes

* **n8n:** 恢复 Ticket 请求并发链路 ([9df5301](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9df5301363c242f46494707442d4bed668fbbbed))

## [1.0.0-beta.3.110](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.109...v1.0.0-beta.3.110) (2026-08-06)

### Bug Fixes

* 兼容响应式 Ticket 日期列 ([2bfbc6a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2bfbc6a28299b8ebec9149584225f93871041a72))

## [1.0.0-beta.3.109](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.108...v1.0.0-beta.3.109) (2026-08-06)

### Bug Fixes

* 稳定定位 Task Center 虚拟列表行 ([d8cbc16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d8cbc16ba2ea9fca7a14dc6ce22b1af50bbec412))

## [1.0.0-beta.3.108](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.107...v1.0.0-beta.3.108) (2026-08-06)

### Bug Fixes

* 按真实 A B 页面识别 Ticket 字段 ([0db7403](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0db7403cefd212bd711548310e6e6f335ba4117c))

## [1.0.0-beta.3.107](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.106...v1.0.0-beta.3.107) (2026-08-06)

### Bug Fixes

* **inspection-report:** preserve TradeBeyond version zero ([42f4c8d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42f4c8d2d56f69585e8e1bdf56212e5ee4626c26))
* **n8n:** recover SAP OData sessions and track incomplete A fields ([541395b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/541395b5dad65135f15c091715ce1c53ee6dbcf7))
* **sap-btp:** 修复 Microsoft 密码登录提交 ([1a7a4a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a7a4a9e0e142f2cb4d52351c87aff12b8a92076))
* **sap-btp:** 隔离未找到 Ticket 并生成彩色汇总 ([487e6da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/487e6daae1ae9d46d37d23bfa48b217b310a6bbb))
* **ticket-owner:** open B tasks by deep link ([86cfcbd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86cfcbdbdb191f1d2c2a0c029bc3744a8aa7d617))
* 下载中心使用浏览器原生下载进度 ([ef7da39](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ef7da396dd475786e185950f70af05882dea6564))
* 修复验货报告无文件批次路由 ([ed6cf07](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed6cf071d25cbaa0323f6308c4388c17e862faf2))
* 复用 Task Center 行级详情入口 ([b9b2b58](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b9b2b582cb7e0c4d9548335d453948684901f6fd))
* 按列表滚动定位 Ticket 详情任务 ([67a2a00](http://172.16.48.208:3001/luenthai-ai/TOS/commit/67a2a003085dfad5cfa6c038d27a35f03707accb))
* 按真实 Task Center 详情列采集 Ticket ([a39fe2a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a39fe2ae54a110042f2e260b23f0820f20070566))
* 校验并恢复 Ticket 列表页面 ([8f4a379](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f4a3798b9c1156ff7829aebb5505fc8efb6135b))
* 每条 Ticket 后恢复 Task Center ([f321250](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f321250be1db0c882c37cd35ef99ea16dfd3d5bb))
* 等待 Claim 后详情入口 ([6a51a9e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6a51a9e93afbaca0dc70ec485ffb1c70c80cdf0c))
* 补齐 Ticket 归属定时任务字段 ([59dcd6f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/59dcd6f2abd45133e06368afbeb96a43cf2447ac))
* 认领后采集 Ticket 详情 ([c74dfb2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c74dfb2f188ca0eb3a577f7e454db0e14e5cff43))

## [1.0.0-beta.3.106](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.105...v1.0.0-beta.3.106) (2026-08-04)

### Bug Fixes

* **n8n-ticket-owner:** preserve OData request origin ([cf832bc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cf832bc7a7f82f060552381907e17fb6353a6b29))

## [1.0.0-beta.3.105](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.104...v1.0.0-beta.3.105) (2026-08-04)

### Bug Fixes

* 修复 Microsoft 登录空账号提交 ([78c6728](http://172.16.48.208:3001/luenthai-ai/TOS/commit/78c6728edc80c5391bac42fe8b89beba3aed23ef))

## [1.0.0-beta.3.104](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.103...v1.0.0-beta.3.104) (2026-08-04)

### Features

* 为 Shipping 增加失败项断点重试 ([01666dd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/01666dd7d9154f05cd33c9aad5b10a0081f30f4f))

### Bug Fixes

* 验货报告长批次自动恢复不中断 ([0c7f253](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0c7f2539c6d74498fbbd53f0dc13ce8508f8e89b))

## [1.0.0-beta.3.103](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.102...v1.0.0-beta.3.103) (2026-08-04)

### Features

* 增加产地证箱数英文检测 ([f7cbfa9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f7cbfa911a13c765e814b8670637aaf7204bd699))

### Bug Fixes

* 修复 Microsoft 密码页登录卡顿 ([d3af866](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d3af8663507712b3ec72e8e8657fdc684d87ae6a))

## [1.0.0-beta.3.102](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.101...v1.0.0-beta.3.102) (2026-08-04)

### Features

* 支持 SAP BTP Provide Feedback 批量处理 ([a93145a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a93145a1d9ad6d5f651f031967d2e82afa2d5112))

### Bug Fixes

* **n8n-ticket-owner:** retain app-scoped request page ([9a8ffe7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9a8ffe71bafc0a8732418e799d64ccaf5460d7cc))

## [1.0.0-beta.3.101](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.100...v1.0.0-beta.3.101) (2026-08-04)

### Bug Fixes

* **n8n-ticket-owner:** initialize purchasing app session ([bba7520](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bba75204a465a6374467627a6fee9899ea4f4976))

## [1.0.0-beta.3.100](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.99...v1.0.0-beta.3.100) (2026-08-04)

### Bug Fixes

* **ticket-owner:** enforce task type field policy ([7a710fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a710fce7aaa594c760a7e408be5f1342874ee9f))

## [1.0.0-beta.3.99](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.98...v1.0.0-beta.3.99) (2026-08-04)

### Bug Fixes

* **n8n-ticket-owner:** bootstrap SAP OData session ([70feaae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/70feaae80118a610276e31b1697b96a1a0e6b9f2))

## [1.0.0-beta.3.98](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.97...v1.0.0-beta.3.98) (2026-08-04)

### Bug Fixes

* archive missing automation artifacts in download center ([d04bb00](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d04bb0013b112de5659f264a67c00045ec3a1425))
* **n8n-ticket-owner:** repair upgraded field policy scope ([8a5f2fd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a5f2fd4b65b8e7ef2e4dd0fdb70e9f88d115b64))
* 修复 Jane 同 PO 数字 Tall 分组 ([bc7f304](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bc7f304dfb8c4e2e2549c886727cb2a81dd82946))
* 合并 Jane 同 PO 数字 Tall 分组修复 ([71b1422](http://172.16.48.208:3001/luenthai-ai/TOS/commit/71b14222642aca342626f13dfafa9392f5444068))
* 同步自动化运行文件直连边界 ([0aa6114](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0aa61148a51d368e4b00acb9fb0817c92595f05c))

## [1.0.0-beta.3.97](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.96...v1.0.0-beta.3.97) (2026-08-03)

### Bug Fixes

* 修复 Jane 成品表尺码分组 ([4aeec78](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4aeec78f75b31df60f1d3ef83f8668f6a10dc775))
* 合并 Jane 成品表尺码分组修复 ([9ffc98f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ffc98f8005af5a9e178c6696d653a1f31f96c82))
* 稳定开发容器环境 ([9b0bb63](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9b0bb6308607036578b634267c46f710e55e7337))

### Performance Improvements

* **n8n-ticket-owner:** use ten focused lookup workers ([107f75c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/107f75c78298e089d097bd8b264ca8a85ddab7d6))

## [1.0.0-beta.3.96](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.95...v1.0.0-beta.3.96) (2026-08-03)

### Bug Fixes

* **n8n-ticket-owner:** enforce per-type export fields ([552607a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/552607af7fd041e57f2a294c20b39b9aa9f99c7b))
* **n8n-ticket-owner:** upgrade deployed row policy ([1a0bad5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a0bad5ab5b3c997b149e2d8467239e4884c6413))

## [1.0.0-beta.3.95](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.94...v1.0.0-beta.3.95) (2026-08-03)

### Bug Fixes

* **ticket-owner:** 修复B类PO与Working Number错配 ([1bf47be](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bf47be8f101081f862063e9a937850e624dae8f))

## [1.0.0-beta.3.94](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.93...v1.0.0-beta.3.94) (2026-08-03)

### Bug Fixes

* **ticket-owner:** process every filtered task ([9c22bc8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9c22bc86af5c07f39530884cbbeebf02673f13b7))

## [1.0.0-beta.3.93](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.92...v1.0.0-beta.3.93) (2026-08-03)

### Bug Fixes

* mark review main ticket export complete ([7099f14](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7099f14dc7b1e23af2cae8e0dc91d174256a4350))

## [1.0.0-beta.3.92](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.91...v1.0.0-beta.3.92) (2026-08-03)

### Bug Fixes

* 修复验货报告大批量下载中断 ([a0f5da7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a0f5da70e1a4e21b2be91969eb2e84136b8827e2))

## [1.0.0-beta.3.91](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.90...v1.0.0-beta.3.91) (2026-08-03)

### Bug Fixes

* **n8n:** remove resolved empty ticket rows ([7d9637a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d9637a26b097365b1a962e9a0827020bea9db6d))

## [1.0.0-beta.3.90](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.89...v1.0.0-beta.3.90) (2026-08-03)

### Features

* 添加 devcontainer 开发容器配置 ([c140129](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c140129326f391e3d48642eec9babc88256d6bd9))

### Bug Fixes

* **n8n:** retry transient SAP OData responses ([ffd2f7b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ffd2f7b7512625f89aea56eaba3b73f3928893b3))
* 清空B类工单Factory字段 ([17ac092](http://172.16.48.208:3001/luenthai-ai/TOS/commit/17ac09233b2de995f1abc96da10b418b7ff549a8))

## [1.0.0-beta.3.89](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.88...v1.0.0-beta.3.89) (2026-08-03)

### Bug Fixes

* **n8n:** collect review main tickets by request ([b779b41](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b779b41fb644aff6fa335cca629e0fbb1fcb0969))
* 修复B类工单多PO只读采集 ([2a71b34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2a71b34d48852537e857f7b0d8d31e53c848784d))

## [1.0.0-beta.3.88](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.87...v1.0.0-beta.3.88) (2026-08-03)

### Bug Fixes

* **n8n:** stabilize ticket field lookups ([789cb16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/789cb16cd600b37171547225a0e9b81775356a3f))

## [1.0.0-beta.3.87](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.86...v1.0.0-beta.3.87) (2026-08-03)

### Bug Fixes

* **n8n:** export tickets with missing PO fields ([acb9ddb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/acb9ddb9c760ad9c3c57afac2dda0a1e6d41efae))

## [1.0.0-beta.3.86](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.85...v1.0.0-beta.3.86) (2026-08-01)

### Bug Fixes

* **n8n:** archive unlimited ticket results safely ([3cfdd77](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3cfdd7739cab0a173356f8dd31e93a10861daf15))

## [1.0.0-beta.3.85](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.84...v1.0.0-beta.3.85) (2026-08-01)

### Bug Fixes

* **ticket:** B 类复用公共多 PO OData ([4cb6d53](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cb6d5375c600727637b0715857084c18c2dfb4c))

## [1.0.0-beta.3.84](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.83...v1.0.0-beta.3.84) (2026-08-01)

### Bug Fixes

* **ticket:** B 类改用 OData 多 PO 采集 ([10caa0f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/10caa0fd482fcf552dbb371d5f93a296c6bb882f))

## [1.0.0-beta.3.83](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.82...v1.0.0-beta.3.83) (2026-08-01)

### Features

* **ticket:** 支持主 Ticket 审核多 PO 采集 ([22447c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/22447c39b42787fc19db62ec5fa3283e20e9358c))

## [1.0.0-beta.3.82](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.81...v1.0.0-beta.3.82) (2026-07-31)

### Bug Fixes

* **n8n:** collect all scheduled ticket tasks ([e8a7a94](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8a7a9448c661223d3cb8d6b7592329da5fc2dea))

## [1.0.0-beta.3.81](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.80...v1.0.0-beta.3.81) (2026-07-31)

### Bug Fixes

* 修复 Jason Result Set 输出字体颜色 ([a7e0b1b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e0b1ba1599cc6ddda0c16d24c0639d2524e8d8))

## [1.0.0-beta.3.80](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.79...v1.0.0-beta.3.80) (2026-07-31)

### Features

* preserve local automation and inspection updates ([c6b318d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6b318d27c19cfe991cf2670a689bdd8f473b16a))
* serve n8n behind a configurable base path ([993eb6d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/993eb6d3cd8b6818c239ba4209efa49e72ca2d72))
* **ticket:** add immediate scheduled collection trigger ([3a3890e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a3890e83e4d3ae321849b38e997f8c19a34e316))
* 完善下载中心批量下载与历史迁移 ([c8b53ee](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c8b53eed7b001ac5cb60be31c60ec31d4d626400))
* 更新Sophia报表格式 ([cdb8232](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cdb82325bb8b9c3d9464ab9c252eeb59447e2ac4))
* 统一 Excel 上传三格式支持 ([0ad88ab](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0ad88abc6295d1040f9d066caa897e26723aec24))
* 统一下载中心与运行文件管理 ([5e7e443](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5e7e443749132dec81f093994b97c77e1876c71b))

### Bug Fixes

* allow explicit n8n cookie transport policy ([5269fef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5269fef1d18bcd39a4c5fa59f5dbb4814ec6ae03))
* **automation:** isolate executors sharing port 3003 ([fb01255](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fb01255cd729e11d7bca7a13a639dac02e2f0bdd))
* **dispatch:** 独立端口并修正 PO 筛选 ([5ca7ba3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ca7ba3de9c31aa14dd8b7b9b1bd5c56abfdf1ec))
* **inspection-report:** 登录时自动启动执行器 ([641aebb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/641aebb70a288c7187ec2f9883740dc592a21293))
* **n8n:** align task type field extraction ([9d8e318](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d8e318c16e974baeccc26f026d0ce39b9f28292))
* **n8n:** allow executor responses beyond five minutes ([3d89803](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3d8980311a6d6257cdd3fde1924919a4225e2c2e))
* **n8n:** allow long-running Ticket collection ([34c2c81](http://172.16.48.208:3001/luenthai-ai/TOS/commit/34c2c8157ad57b446236305d3171ca850d1d7651))
* **n8n:** bind final Task Center field definitions ([9f71485](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9f71485ac046af57c75582ec5df4dee9d7da224a))
* **n8n:** bind login input and submit target ([97202ad](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97202ada79c7d8e7892f671e12026bfdd32a1670))
* **n8n:** bind Task Center fields per ticket ([802f3ee](http://172.16.48.208:3001/luenthai-ai/TOS/commit/802f3ee8a92b9a820338e3c998c294f0758ed7a3))
* **n8n:** build rows from canonical SAP tasks ([83869ec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83869ecabbd533847ce25d645ad90a101037e03b))
* **n8n:** confirm live Microsoft login input ([54901a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54901a3b64d7f78b170fe43ffd1e5d3f7a8bd795))
* **n8n:** continue login when password page replaces email ([1343fe7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1343fe78c2a5e0302a5e03eff6594bdb5aff35bc))
* **n8n:** decode ticket fields from SAP definitions ([f997794](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f997794f64b6179c1203396f6c0cff81602f21dd))
* **n8n:** discover Microsoft login inputs in frames ([90d17cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90d17cf23b07ffaf2ec62b1b67dbbc39098bae6e))
* **n8n:** exclude account picker placeholders from login success ([624046d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/624046dda812574dc5d37e474ae2ea14a4cbd779))
* **n8n:** fall back to Task Center collection API ([014fc30](http://172.16.48.208:3001/luenthai-ai/TOS/commit/014fc307185bbdd6aa2e2fe99d0cea4158257e23))
* **n8n:** fill transient Microsoft password immediately ([a253ccf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a253ccf62e8ddcc4eb5b19f9db996182f6a7dfd7))
* **n8n:** ignore hidden Microsoft email controls ([07a5359](http://172.16.48.208:3001/luenthai-ai/TOS/commit/07a535972c9cfd38b27fec88da59c5f5024ebe1d))
* **n8n:** ignore hidden Microsoft password input ([21b0d64](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21b0d64aee2b656e7d872e3e432fa548173fc1dc))
* **n8n:** isolate Task Center readiness patch ([43ffb2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/43ffb2c420d368c334d41469937e7b0765e044b2))
* **n8n:** keep exports when task types are absent ([e1fd54a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e1fd54a1ecb8295c4f8ca1fda78fddfac841fc90))
* **n8n:** keep ticket fields in direct collection ([4561791](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4561791ba195b7b2d7f26c3200886fad15032152))
* **n8n:** make Microsoft login submission stateful ([094123a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/094123a07e5cf18978a85fcd80fc95cd911c608d))
* **n8n:** map ticket PO by field name ([1909635](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1909635c6d5d1b67050fab9ff92b7ec64f80095f))
* **n8n:** mirror ticket export summary ([b60af53](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b60af535e3f72a2469aca25eda3e0774b8acb2bb))
* **n8n:** pin container startup command ([77f70ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/77f70efb61eb829f5f21484150a3ed4bce61ce5a))
* **n8n:** repeat Microsoft account transitions ([6c530f5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6c530f53eb2eda84d443435e6ff68da4da2a0bdb))
* **n8n:** require previous login state to exit ([ac72a32](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ac72a3218855120ab89a9195eca899fdd67ee178))
* **n8n:** require stable Microsoft login state ([54d6b7d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54d6b7d3d76f5e9078fcd8435610940914d508cc))
* **n8n:** restore manual ticket owner execution ([f57a4c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f57a4c3cbd9830a1a5aa465f807fe235cf17375b))
* **n8n:** retry Microsoft email with Enter ([82f7c35](http://172.16.48.208:3001/luenthai-ai/TOS/commit/82f7c35749c070d113b78c215cbbd4b5de09ac44))
* **n8n:** retry replaced Microsoft login inputs ([1ed4aca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ed4aca8728f430f81ed8d8520b8836bb549c8d1))
* **n8n:** retry slow transient browser sessions ([4424860](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4424860b57342fd7d05af2f2430b7f256c572ef7))
* **n8n:** route raw Task Center fields by task type ([90ff160](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90ff1605e136428f763ba2fa41e0b25de304a8f0))
* **n8n:** support CRLF login diagnostics ([dc3201e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dc3201e66f76bbd1868d449bcba9fcf47fc85252))
* **n8n:** support login adapter upgrades ([c704c2f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c704c2f08899dd828f93ac4fb02317e1c6802227))
* **n8n:** trust explicit ticket PO fields ([5434b66](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5434b663b227a99b2c6927c23eadf354b4468bab))
* **n8n:** upgrade deployed login state machine ([64d2cd1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/64d2cd1c3688c4b3d5d65a0d20abd2de917e8f3c))
* **n8n:** upgrade deployed ticket adapter safely ([e4dc52b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4dc52b96804cee8ac543c867a2eca652ec1db2f))
* **n8n:** upgrade existing Task Center images ([11f8969](http://172.16.48.208:3001/luenthai-ai/TOS/commit/11f89691854c01d87159a8206cbc45d6351b0cd8))
* **n8n:** wait for interactive password control ([9d8dcf6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d8dcf655c340faefb079e821751260098c92260))
* **n8n:** wait for real Microsoft login state ([fa20236](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa2023614e4bc3605d38aa75f194838461adaf59))
* **n8n:** wait for SAP task definitions ([b24e3a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b24e3a1cb7aa9c4895d4c295f28b0bdadd733110))
* **n8n:** wait through transient email rerender ([f504215](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f50421590f2597411ad4db337f87c2c8d4c47fcd))
* 下载中心支持千份文件批量下载 ([c65667f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c65667f48376aa99bd238984b0a11aebf7bcf5cd))
* 优化下载中心筛选栏布局 ([431a1b2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/431a1b2947f68d6df63e549976342875f1b25554))
* 优化验货报告登录与运行页布局 ([6709ff5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6709ff5c3fde0880b323fb1b29c6c89cc16b51e1))
* 修复 Jason Result Set Bulk 规则 ([176e5b8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/176e5b8a9c02ae081d5f81034104c99d308fd337))
* 修复 TC INV 费用原因点击遗漏 ([55b87d9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/55b87d97a958fa170ce917047eabdd6408f0260c))
* 修复自动化状态卡片门禁 ([80e52a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/80e52a39df43a49746d9280eed168edc967b4c77))
* 修复验货报告下载与历史时间显示 ([44d89fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/44d89fc89fc1b1a70eef6969d3c3cc0bab7071a8))
* 修复验货报告打印边距与版本回退 ([8b5f83b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b5f83b1c4f79e37938bb0bc4b9f13ff3c558c3b))
* 修正下载中心文件生成时间 ([b6a8a3b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b6a8a3bd0128b31bbd345d86e7e5b4b7bcb7176f))
* 修正验货报告 PDF 统计口径 ([0b865e5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0b865e5a1acf1bf907e3eac58d9a9e298919d205))
* 同步版本更新缓存 ([42ef342](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42ef3429527cd580a280164fe2cf5ed4d71d2f3f))
* 同步版本更新缓存 ([62278df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/62278df5f731b0e2fc673505d8e0c842a955f5c0))
* 启用验货报告六路并发打印 ([ff76df1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ff76df1774d563eec53c618d7eb8afc56e83f118))
* 支持手动执行定时采集工作流 ([956746d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/956746d54605aa1db3114c486de4c591a19058b6))
* 稳定箱单四并发下载等待 ([a595fc3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a595fc3762726b536a7db97eb3fd9a7dfc2d9587))
* 稳定箱单导航与验货报告断点计数 ([efee0d4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/efee0d42deec8bed19b9fd4a19e9d554e54dbccf))
* 补充样品自动化英文翻译 ([df7538a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/df7538adfe2f6f252252e951f0e6668684715847))
* 补齐三格式上传主线回归 ([6126756](http://172.16.48.208:3001/luenthai-ai/TOS/commit/61267562151846403e2cd4e8188e82760daf3af0))
* 调整 Sophia 报表格式 ([cea9e83](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cea9e83e964049a67d775c11b153d8b9ddbb9ffe))
* 验货报告固定使用谷歌浏览器 ([21847a0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21847a0a35390fffef6ad09e07431960b8392466))
* 验货报告失败单循环重试 ([f9aed76](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f9aed76f955a5d6fbd9cad39b04d1601727637ea))

## [1.0.0-beta.3.79](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.78...v1.0.0-beta.3.79) (2026-07-29)

### Bug Fixes

* 收紧定时采集容器文件权限 ([b551cea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b551cea247c399813c6df1f0349fbaa611e6f2d4))
* 隔离定时采集浏览器进程环境 ([3a46fad](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a46fad3777561cfac6d37954a57e6cf023ef8c1))

## [1.0.0-beta.3.78](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.77...v1.0.0-beta.3.78) (2026-07-28)

### Features

* 新增 Ticket 归属服务器定时采集 ([a2c9441](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a2c9441465e026c7823166a74a17c1c32a550557))

## [1.0.0-beta.3.77](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.76...v1.0.0-beta.3.77) (2026-07-28)

### Bug Fixes

* 更新 Jane 成品表上传文件名称 ([559c5bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/559c5bde89d8fd4f05def14cbbaff655f2d4dea1))

## [1.0.0-beta.3.76](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.75...v1.0.0-beta.3.76) (2026-07-28)

### Bug Fixes

* 修复 Jane 带点尺码分组 ([50529ca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/50529ca0196eff7d2e289ea462e37e55a31bdd4e))

## [1.0.0-beta.3.75](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.74...v1.0.0-beta.3.75) (2026-07-28)

## [1.0.0-beta.3.74](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.73...v1.0.0-beta.3.74) (2026-07-28)

## [1.0.0-beta.3.73](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.72...v1.0.0-beta.3.73) (2026-07-27)

## [1.0.0-beta.3.72](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.71...v1.0.0-beta.3.72) (2026-07-27)

### Features

* SAP Proceed 改用四并发模拟请求 ([0c11ee5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0c11ee55c4d8ca1bc632b57d83257ad2f4116926))

## [1.0.0-beta.3.71](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.70...v1.0.0-beta.3.71) (2026-07-27)

## [1.0.0-beta.3.70](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.69...v1.0.0-beta.3.70) (2026-07-27)

### Features

* 新增 SAP Proceed with Request Case 级处理 ([00dd4ee](http://172.16.48.208:3001/luenthai-ai/TOS/commit/00dd4ee583d40b3ff181b45d81608dcb4bce88ee))

## [1.0.0-beta.3.69](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.68...v1.0.0-beta.3.69) (2026-07-24)

### Bug Fixes

* 修复 Eric Destination Extract PODD 输出 ([e2e7abe](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e2e7abe51a1a10c402ed4ee858df1a28e918d9a3))

## [1.0.0-beta.3.68](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.67...v1.0.0-beta.3.68) (2026-07-24)

### Features

* 同步样品自动化独立 VENT 链路 ([7e86e92](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7e86e929320f8e9d201d1f2dfb81462ac47362ce))
* 同步自动化小助手最新执行逻辑 ([342c8af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/342c8af623097a1c33530bd7d93042e9293a050e))
* 完善样品自动化多 PDF 批次确认流程 ([5a94509](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5a94509677111d0f19b9a782a46adebaea23916b))
* 对齐样品自动化 VENT 模板 Excel ([9a9365f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9a9365f92fefa8e95d79dc02d4ab58fe4808da36))
* 更新 Dispatch 批量审批自动化 ([0cbebbd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0cbebbdf6432bef01798d7bdcfcf491ed5c9550a))

### Bug Fixes

* 严格优先处理 Pending 箱单结果 ([e0e8b81](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e0e8b811d2d149606324c60ed2a75213ebae0725))
* 修复 Eric 目的地日期核对逻辑 ([effa2b9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/effa2b93a8a9b3b47d48f0940e7228be8454a027))
* 修复服务器网页样品 PDF 后端路由 ([e98857a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e98857ad4de3a6b703f4e3133e5942afc999208a))
* 同步样品自动化合并门禁 ([9068c67](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9068c67f38d877e55cc22855303848f9e9ef4b4e))
* 完善 XO TC INV 多费用回显校验 ([b210280](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b2102807fa31d6a939ca15a115006604a07cc9aa))
* 完整导出 ticket 多 PO 数据 ([fa7a44b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa7a44b509143b17723e5da3abcef4812c156d9c))
* 忽略未实现 ticket 类型并增加导出汇总 ([c93409b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c93409bbf2c94d3769be473b60ac9a0952dc9488))
* 统一 Excel 表头诊断与测试隔离 ([cdba626](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cdba62684602a9fb76390fba4e2e105a8f651a19))

## [1.0.0-beta.3.67](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.66...v1.0.0-beta.3.67) (2026-07-20)

### Bug Fixes

* 规范化 Jessca 发票号匹配 ([eb37598](http://172.16.48.208:3001/luenthai-ai/TOS/commit/eb37598ab680e965401031b423c793b31cfd8067))

## [1.0.0-beta.3.66](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.65...v1.0.0-beta.3.66) (2026-07-20)

## [1.0.0-beta.3.65](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.64...v1.0.0-beta.3.65) (2026-07-20)

### Bug Fixes

* 修复 Jessca 发票大写金额识别 ([57c8b31](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57c8b31b059d8b10d89b938894ed9dfa7f336f4e))

## [1.0.0-beta.3.64](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.63...v1.0.0-beta.3.64) (2026-07-20)

### Bug Fixes

* 支持 Excel 上传 xlsm 文件 ([707895e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/707895eb2ca07532e7d43c8e3dc11d55c303fee1))

## [1.0.0-beta.3.63](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.62...v1.0.0-beta.3.63) (2026-07-20)

### Bug Fixes

* 同步 SAP 与 TC INV 自动化修复 ([326c55a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/326c55a444133568d90fec1b466584cfdb4a70d1))
* 完善 SAP PO 决策批处理与热更新打包 ([0f1f613](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1f613448d43815e9bbbea2a703a76f36c43ee8))

## [1.0.0-beta.3.62](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.61...v1.0.0-beta.3.62) (2026-07-17)

### Bug Fixes

* 兼容内销对账英文表头 ([5a3e40a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5a3e40acd71c7982cf9e553690ecbc92b1891cde))
* 去重版本更新默认记录 ([55f10fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/55f10fce7adbcd7ded7236106a18e6bf33b868d5))
* 统一 Microsoft SAP 源码小助手 3.79 ([262702f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/262702fda76a67b3c9639a0598e7981656da5414))

## [1.0.0-beta.3.61](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.60...v1.0.0-beta.3.61) (2026-07-16)

### Bug Fixes

* 修复 Jane 成品表合并格式问题 ([95da440](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95da44038cd333d1e2adf28d54bf79d414738d1f))
* 修复 Jason Result Set Sample MSO 筛选 ([94942c6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94942c6ff2ccbb184110c7d3e633311e5dd1d830))
* 修复 Jason Result Set Sample PODD 日期 ([d0de016](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d0de016e969e8bdbf856debc14ab4db92edb7631))
* 修复Eric核对Shipment Mode回写 ([b9f0769](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b9f076916838819453cd0ecb1ed3374e82f5d3ef))
* 持久化自动化凭据密钥与保存状态 ([a6d6ff3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a6d6ff357a20790085fc120a68f8a5f010f5ea0c))
* 支持 Ticket 与 InforNexus 自动化并行运行 ([66a2ce8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66a2ce857449178c02ebd3d019e3b3ca5d250af6))
* 稳定TC INV批处理与自动化账号布局 ([8cee7b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8cee7b0ebb0d826a239edb04c2235f019c0be63b))
* 补充账号档案英文翻译 ([6bffbe9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6bffbe9d11539685456a160edaefbb3caeae251b))
* 随服务器包同步后端维护脚本 ([123052f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/123052fe968ca8055d35dbcc82e0f75e9b45e53a))

## [1.0.0-beta.3.60](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.59...v1.0.0-beta.3.60) (2026-07-16)

### Bug Fixes

* 优化Sophia Tina公式报表格式 ([758b7b3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/758b7b3dd035a694b199b6bb0616bc49f0b14294))
* 修复 Eric SP 表头 ([6d66626](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6d66626887591fde4d825df2eba617c03bfdd764))
* 修复 Eric SP 表头 ([9a19428](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9a194288d152fb8ec9496ba3f40c63f171fead1c))

## [1.0.0-beta.3.59](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.58...v1.0.0-beta.3.59) (2026-07-15)

### Features

* 添加 Jane 成品表合并 ([04b92cc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/04b92cc30cb02d356bb04766cde4ed5d7c1fd836))

### Bug Fixes

* 防止产品发布降级小助手与自动化模块 [skip ci] ([870620a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/870620a8dfd54dec663aa6de1806c7a09546f606))

## [1.0.0-beta.3.58](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.57...v1.0.0-beta.3.58) (2026-07-15)

### Bug Fixes

* 修复 Ticket 归属全量采集与 D 类导出 ([4a9bc0d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4a9bc0d2788cc9fc715ef323fbdf7ca1d1c4f104))
* 汇总自动化链路稳定性修复 ([2efbb51](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2efbb51c2df120a983985c7d5266f546e91d1170))
* 补齐小助手自动化运行依赖 ([4e20738](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4e20738a6deac123d65fe78466eb31ba92494bcf))

## [1.0.0-beta.3.57](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.56...v1.0.0-beta.3.57) (2026-07-15)

### Features

* 添加通用 Excel 智能处理与异步归档 ([8cc6323](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8cc63232b5987a779c85126bf398d52c5fd0a0c3))

### Bug Fixes

* 修复 Ticket 归属全量采集与 D 类导出 ([cd609f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cd609f7db24710a27470d0d53a014e97760efc89))
* 修复新龙泰小屏页面底部滚动 [skip ci] ([b628da3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b628da3097b7c5b0b75c9bd0dd97ea249596051c))

## [1.0.0-beta.3.56](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.55...v1.0.0-beta.3.56) (2026-07-15)

### Bug Fixes

* 稳定箱单下载与自动化结果 [skip ci] ([8b2819c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b2819c658a18e6d69f85f612169914659b0c4ce))
* 修复新龙泰小屏页面底部滚动 [skip ci] ([b628da3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b628da3))

## [1.0.0-beta.3.55](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.54...v1.0.0-beta.3.55) (2026-07-14)

### Features

* 更新 XO TC INV 结果表与审批状态 ([22d028a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/22d028af73b25d803e88194f38f1aef3c8a54fc7))

### Bug Fixes

* 修复 Jason Result Set Sample PODD 输出 ([6125983](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6125983ad1e76899d98d688d5aaf61758b0e1687))
* 修复 Sophia Tina Excel 2010 兼容性 ([f49d049](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f49d0498247fa2f26dde3f41918532cdd2743be2))
* 修复 Sophia Tina Excel 兼容性 ([68a8008](http://172.16.48.208:3001/luenthai-ai/TOS/commit/68a8008d6498e5934a9706180aca8dad4c33fb0c))
* 修复 Sophia Tina Y2Y 双图输出 ([f2a71d7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2a71d7edc76a8663b46300a5e956c697febe8b1))
* 修复 Sophia Tina 公式报表兼容性 ([5ed2506](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed2506ceac8c1323bafa4a96cd44d91ee6b32cd))
* 修复前端直连请求边界检查 ([e47be5e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e47be5e95d6cba3926df02dcffc48457ec860e20))
* 修复新龙泰日期补零格式误判 [skip ci] ([0f1b23a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1b23a43a7e6dd9df0265581e3a1c405f6dc9ee))
* 修复服务器更新包脚本行尾 ([6378cc8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6378cc8ba3597160ede786293720acb248695e2a))
* 修复版本更新页首次加载错误 ([9bee799](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9bee799df8a176b1655555b6b26097626ba2bf6b))
* 加速小助手模块热更新并修复进度卡顿 ([6f4a18e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f4a18e90ce3c8a516fa586ff87dc51e3fda955d))
* 增强 Shipping 网关恢复并发布小助手 3.56 [skip ci] ([da1a9c5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/da1a9c5bbe274ac380d2aa5c7cb4ed55a598e7b6))
* 恢复 Shipping 后续 Create Shipment 链路 [skip ci] ([1a1c0b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a1c0b066b921cdcac2e019f62f82d5d635fc821))
* 补充样品自动化英文翻译 ([95dc54a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95dc54a08d39f4158fe89832eebb413dc4f9c1b0))
* 适配 Work Sales 新模板 ([ae169a5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ae169a5df54756dadfad2c2da160e3cc31a3d46f))

## [1.0.0-beta.3.54](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.53...v1.0.0-beta.3.54) (2026-07-13)

### Bug Fixes

* Auto Add 单独使用 Chrome 执行 ([3f4545a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3f4545a5adbdcba0aaad42319f7bce2b5bc6d583))

## [1.0.0-beta.3.53](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.52...v1.0.0-beta.3.53) (2026-07-13)

### Bug Fixes

* 修复小助手长路径热更新解压失败 ([e67ee63](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e67ee6336dbf84fe369f9e1dc9e5eb70762a53d2))

## 1.0.0-beta.3.53 (2026-07-13)

### Bug Fixes

* 修复其他用户电脑因 Windows 长路径限制无法解压自动化热更新包的问题。

## [1.0.0-beta.3.52](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.51...v1.0.0-beta.3.52) (2026-07-13)

### Bug Fixes

* 修复万代后半段与模块热更新报错 ([0f7fb06](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f7fb06d243463ea401583b87a285f9ffe3da117))

## [1.0.0-beta.3.51](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.50...v1.0.0-beta.3.51) (2026-07-13)

### Bug Fixes

* 拆分 Sophia Tina Y2Y 图表 ([5cbe76a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5cbe76a0666be62efb1951a64c9cfc40ce2ee817))

## [1.0.0-beta.3.50](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.49...v1.0.0-beta.3.50) (2026-07-13)

### Bug Fixes

* 修复发布版本基线倒退 ([f8d2eb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f8d2eb66eaa9d36b3069ad9398b3b62fb1e1f8fa))
* 修复服务器页面后端路由 ([2915e86](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2915e862c79daef5804049dd9a272eb7ad7f938b))

## [1.0.0-beta.3.48](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.47...v1.0.0-beta.3.48) (2026-07-13)

### Bug Fixes

* 修复发布版本基线倒退 ([f8d2eb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f8d2eb66eaa9d36b3069ad9398b3b62fb1e1f8fa))

## [1.0.0-beta.3.47](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.46...v1.0.0-beta.3.47) (2026-07-13)

### Features

* 发布批次自动化台账与统一运行基础设施 ([95e5225](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95e52251483d9371c138fdf39d744089da2348e2))
* 新增Dispatch自动化并修复3003接管 ([e437d42](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e437d42eb0c77dbe357519fbcb28304070aa15dc))

### Bug Fixes

* 修复自动化热更新包首次启动失败 ([14988e3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/14988e3b9bf64019e9677e1c12a37f861e0c7cf3))
* 强化自动化归档与运行安全 ([1e0ad26](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1e0ad2695922f9636a206f5e5fcc4521ffff80de))
* 恢复桌面完整安装包构建脚本 ([b050f47](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b050f472aa9e6101600d38797696b1bbe7ce5f7b))

## [1.0.0-beta.3.46](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.45...v1.0.0-beta.3.46) (2026-07-10)

### Bug Fixes

* 增强SAP任务认领与决策编辑 ([d6e35e8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d6e35e8f6666ab9e8068c70c21f23139f79a4962))

## [1.0.0-beta.3.45](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.44...v1.0.0-beta.3.45) (2026-07-10)

### Bug Fixes

* 增强批量自动化幂等执行与PDF下载 ([b1c2622](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b1c2622cda49ca67f86314544aac2b62055d0f0d))
* 稳定箱单批量审批下载 ([b85383c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b85383c0df9a538abc06eda07526353f41971cc0))

## [1.0.0-beta.3.44](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.43...v1.0.0-beta.3.44) (2026-07-10)

### Bug Fixes

* 修复 Packing List 货描缺失定位 ([01cc869](http://172.16.48.208:3001/luenthai-ai/TOS/commit/01cc8699c4ae385611a3bd274ef2f18c32734592))

## [1.0.0-beta.3.43](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.42...v1.0.0-beta.3.43) (2026-07-10)

### Bug Fixes

* 修复新龙泰备注与优化自动化等待 ([21e4e26](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21e4e26e25d8f958ffcf58c0d974357c2efeb53a))
* 统一 Sophia Tina 报表期间排序 ([21e4dd0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21e4dd080a5713d38697371baed2802847bcfc60))

## [1.0.0-beta.3.42](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.41...v1.0.0-beta.3.42) (2026-07-10)

### Features

* 优化 Sophia Tina 报表生成 ([cf2c08e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cf2c08e4e98025170314bdd2922e607db06feed6))

### Bug Fixes

* 修复自动化执行与小助手热更新链路 ([8a3daf6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a3daf6f30642e37446f1067cd5b4ddb30b9604e))
* 同步发布说明版本 ([38dce1c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/38dce1c1b99c653a93aabafa2271c904870f0118))

## [1.0.0-beta.3.41](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.40...v1.0.0-beta.3.41) (2026-07-10)

### Bug Fixes

* 修复小助手自动化模块热更新地址 ([8f7bc75](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f7bc75a624daa8719e866eb27d60a6c5c2c1a5b))
* 统一TC INV生成发票文件名 ([f82df0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f82df0e819f342a0076d0e1dc4f29e2c623ed138))

## [1.0.0-beta.3.40](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.39...v1.0.0-beta.3.40) (2026-07-10)

### Bug Fixes

* 修复 Released Bulk 原因下拉被识别为日期 ([777a8e2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/777a8e2be14424e50a202479f71379725ffe6b98))

## [1.0.0-beta.3.39](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.38...v1.0.0-beta.3.39) (2026-07-10)

### Bug Fixes

* 修复 Released Bulk 交期提交与 Shipping 汇总页兼容 ([853158c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/853158c347ec0116b7d7ad252ee2f2e0e4884bdc))

## [1.0.0-beta.3.38](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.37...v1.0.0-beta.3.38) (2026-07-10)

### Features

* 添加 Jessica Packing Goods Description 检测 ([4ffc9e7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4ffc9e7d343729b5ea3cc07a02185454161311fd))

## [1.0.0-beta.3.37](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.36...v1.0.0-beta.3.37) (2026-07-10)

### Bug Fixes

* 修复 Ticket 登录后浏览器异常关闭 ([e9e39c6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e9e39c68e2bcac346d00e84d1066c81bb1a4580f))

## [1.0.0-beta.3.36](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.35...v1.0.0-beta.3.36) (2026-07-10)

### Bug Fixes

* 修复 Shipping 模块包解压兼容 ([a63b878](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a63b8784fd9813a9e9f57a23345f9ec7e5f83d23))

## [1.0.0-beta.3.35](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.34...v1.0.0-beta.3.35) (2026-07-10)

### Bug Fixes

* 修复 Ticket 与 Shipping 自动化流程 ([170e584](http://172.16.48.208:3001/luenthai-ai/TOS/commit/170e5849bdcf08e2e53b71c42d3b8af0b35241e5))

## [1.0.0-beta.3.34](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.33...v1.0.0-beta.3.34) (2026-07-10)

### Bug Fixes

* 添加 iPlex 异常清单输出 ([a7e1164](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e11647837c3c2318d19a2b6460a8454911bad9))
* 统一Excel处理页按钮排序 ([d5cffd7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d5cffd7db280dd44734ce8eeee3ab46b76e5340a))

## [1.0.0-beta.3.33](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.32...v1.0.0-beta.3.33) (2026-07-10)

### Bug Fixes

* 修复 Shipping 跨页全选与交期写入 ([12bd02c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12bd02c2a81f81ba37b5f38713caa213f03d108d))
* 修复自动化执行器未启动状态提示 ([1d238f8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1d238f80669c28524b8c46d244754a108c57f374))
* 修复首页北京时间与任务归属 ([fa90eea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa90eea0dbb8823de4169dfe9e831a3874a06d44))

## [1.0.0-beta.3.32](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.31...v1.0.0-beta.3.32) (2026-07-09)

### Features

* 优化浏览器自动化执行与菜单 ([13ce406](http://172.16.48.208:3001/luenthai-ai/TOS/commit/13ce4063fe09cae7d8ff64b5242b3448b4ba744b))
* 添加 Jessica TC INV 生成 TMS Invoice ([1578112](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15781120ecc7354db0bd8295d6c30fe273ed5004))

### Bug Fixes

* 优化自动化执行与小助手发布 ([fa54f24](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa54f2452fced65154d5e54455e5f954c815a7e7))
* 修复 Jason GPS 仓库筛选 ([9e0f20f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9e0f20f8e791c535f2e3f5083ef6fa881d0aa609))
* 修复 Jason handover date 筛选 ([b12725f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b12725fa66d43be1da14038cac8d1066e5189030))
* 修复 Jason Result Set 读取错误维度 ([89a8912](http://172.16.48.208:3001/luenthai-ai/TOS/commit/89a891296399bcb325443aa75795e86534c53013))
* 兼容 TOTAL SAY 大写金额 ([0aeccc0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0aeccc0aa73fbe373e5fc02db90b6f14c4e7ef8e))
* 更新 Jason Result Set Excel handover date 表头 ([a1e0a7b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a1e0a7bca62d8afd119ebb6b0b2ceeb74d6f27c4))
* 更新 Jason 工厂名称短码 ([36be155](http://172.16.48.208:3001/luenthai-ai/TOS/commit/36be1552bb5382d1de793514bed566102a9c193d))
* 补充 TC INV 费用行判断 ([dc72b90](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dc72b906fea63cc42a500f5a754744138b9e7547))
* 调整 Eric 核对结果输出 ([a18b2db](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a18b2db2db196021b0efbdd63834291788fc66d8))
* 调整 iPlex 异常列表表头 ([2a6d586](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2a6d5865431f04233bb50072e6abf9be257c38fb))

## [1.0.0-beta.3.31](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.30...v1.0.0-beta.3.31) (2026-07-09)

## [1.0.0-beta.3.30](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.29...v1.0.0-beta.3.30) (2026-07-09)

### Features

* 优化 Jason Result Set Excel 筛选 ([4a664bf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4a664bfe4e62a8035e4c4488cd94e3bf5905b735))
* 添加北京服务器本机部署脚本 ([fa4d5b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa4d5b0c2c36824abf7a8b1eb1ebe78bcd8e5530))
* 识别 Equivalent sea freight 字段 ([05f3c42](http://172.16.48.208:3001/luenthai-ai/TOS/commit/05f3c42c34aac23083c1422140e1064de1c58774))

### Bug Fixes

* 修复 released Bulk 账号下拉遮挡 ([8bacc1c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8bacc1ce9cc0655b07630a0e3c2cf30119de874a))
* 修复前端检查失败 ([27fe83f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/27fe83fe8446e521245a7dfdba3d72c6d14f9921))
* 修复北京部署远端脚本传输 ([c58d5e2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c58d5e222bc44035e093daa6952538b523cba50e))
* 修复本机服务器包前端构建 ([87c9b91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/87c9b915ad39eb7c982cc6740853cd500476b173))
* 兼容 XO TC INV Submission 日期 ([4fc2d65](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4fc2d65246c719d41ac0c64edd1545a6f66214a4))
* 完善万代 shipping 后半段下载 ([ee3d641](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee3d641da27d9b715b176216d6ffe2f3320acb01))

## [1.0.0-beta.3.30](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.29...v1.0.0-beta.3.30) (2026-07-08)

### Features

* 添加北京服务器本机部署脚本 ([fa4d5b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa4d5b0c2c36824abf7a8b1eb1ebe78bcd8e5530))

### Bug Fixes

* 修复北京部署远端脚本传输 ([c58d5e2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c58d5e222bc44035e093daa6952538b523cba50e))
* 修复本机服务器包前端构建 ([87c9b91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/87c9b915ad39eb7c982cc6740853cd500476b173))

## [1.0.0-beta.3.30](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.29...v1.0.0-beta.3.30) (2026-07-08)

### Features

* 添加北京服务器本机部署脚本 ([fa4d5b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fa4d5b0c2c36824abf7a8b1eb1ebe78bcd8e5530))

### Bug Fixes

* 修复本机服务器包前端构建 ([87c9b91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/87c9b915ad39eb7c982cc6740853cd500476b173))

## [1.0.0-beta.3.29](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.28...v1.0.0-beta.3.29) (2026-07-08)

### Bug Fixes

* 调整 Jason Result Set Excel 输出格式 ([b61ae88](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b61ae888833974282a183a0b6c5ae2e12edb62a1))

## [1.0.0-beta.3.28](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.27...v1.0.0-beta.3.28) (2026-07-08)

### Bug Fixes

* 按当前站点下发自动化模块清单地址 ([16e7d4c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/16e7d4cffce8841f6d04d7f59656c8fe5edc40f5))

## [1.0.0-beta.3.27](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.26...v1.0.0-beta.3.27) (2026-07-08)

### Features

* 完善 Jason Result Set Excel 输出 ([3470433](http://172.16.48.208:3001/luenthai-ai/TOS/commit/347043315c463ac7d0f96a0e2cf99756ba90a435))
* 新增 XO Trade Card INV 自动化模块 ([81f0d6d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/81f0d6d9a5de24a217442fca805956c2e7c13972))
* 添加发票大写金额核对 ([dbccd4e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dbccd4e0d5065402fcd914dfc0da44bb55da4a89))

### Bug Fixes

* add invoice download result dialog ([cf1a5c5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cf1a5c5305e3f2b9c2e266d2eac842105aba5371))
* keep single invoice download completion dialog ([82389a8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/82389a8832ce0df3212a6961a5d5117282ddcd4a))
* 修复 Jane Summary Article 排序 ([978090a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/978090ab8796c9a2a431dc4e5f7cb7c7548ef35c))
* 修复 Jane 成品表尺码与排序 ([616f9c4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/616f9c409e46a0c637cd94cae2f8c68197f62d2e))
* 修复 Jane 成品表段内明细排序 ([1fbc950](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fbc95021bb04e75fb3fc5d7acd2ae52e9e8bf6d))
* 修复 Jane 成品表连续点排序 ([ac5e42e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ac5e42e3c6ec49e778fc7b8e46a2bacc0c7b317a))
* 修复 Jason Result Set Excel 输出和历史统计 ([0c8ca18](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0c8ca18e6e8fc7642fc9da3939d800654e00da90))
* 修复 PO 自动下载 lint 错误 ([8851605](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8851605f4141436858621e783c4805c7e9d51a74))
* 修复 PO 自动下载前端测试 ([6bc0b3d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6bc0b3d95c4b0953aa7236e3e309beb4640bc729))
* 小助手安装包排除运行产物 ([3290bde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3290bdee25bee54c034369e35bcbac82060b5de4))
* 支持 TC INV ZEQS 费用行 ([c6eea7e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6eea7e736ba9821879547a22d27cb49e13864d0))
* 支持 XO TC INV 空金额直接 Validate ([9437d94](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9437d944086743a741274cd691b92d902afc7dee))
* 统一 automation modules 到 3.27 并增强 invoice 下载容错 ([60e0258](http://172.16.48.208:3001/luenthai-ai/TOS/commit/60e025860a0394ae22ea96a02856bd2902801878))
* 调整 InforNexus 自动添加录入节奏 ([bddb47d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bddb47d807ee2404cf8de3117fe525eab8fa486a))
* 调整 XO TC INV ZEQS 费用解析 ([b826010](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b82601044b91918c635ce5516447a64466af5c59))
* 调整 XO TC INV 空金额日期预览流程 ([3ef3473](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3ef3473815e9a71f9436aaae8f9a7d09f048bbc5))

## [1.0.0-beta.3.27](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.26...v1.0.0-beta.3.27) (2026-07-07)

### Features

* Invoice 自动下载新增 `STATUS = new` 下载支持

### Improvements

* Invoice 自动下载请求链路增加 302/502 重试与重定向跟随，降低同批次波动失败
* 下载成功后页面弹窗展示完成数量、失败项与保存目录

### Bug Fixes

* Invoice 查无结果或 PDF 暂不可用时，直接返回更直观友好的失败提示
* 修复 Infornexus 自动搜索并添加 `completedCount` 未定义报错

## [1.0.0-beta.3.26](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.25...v1.0.0-beta.3.26) (2026-07-07)

### Features

* TC INV Validate 后下载PDF ([16953c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/16953c1bfcccae5587a87706cadd9f3543307ae9))

### Bug Fixes

* 修复 Jane 成品表尺码分组 ([1bdf2f3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bdf2f3df6f0460c37b0a6517d3adaee6490fca6))

## [1.0.0-beta.3.25](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.24...v1.0.0-beta.3.25) (2026-07-07)

### Bug Fixes

* name Xinlongtai preview PDF by invoice ([da93fc7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/da93fc7607f2dca9b7faf2f96409931e3c65f390))

## [1.0.0-beta.3.24](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.23...v1.0.0-beta.3.24) (2026-07-07)

### Bug Fixes

* 箱单签核弹窗确认按钮点击 ([0943599](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09435998aca38841a6436e985aca557b93ff8b69))

## [1.0.0-beta.3.23](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.22...v1.0.0-beta.3.23) (2026-07-07)

## [1.0.0-beta.3.22](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.21...v1.0.0-beta.3.22) (2026-07-07)

## [1.0.0-beta.3.21](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.20...v1.0.0-beta.3.21) (2026-07-06)

### Bug Fixes

* improve Sophia Tina Excel 2013 output ([a384a7e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a384a7e2e377e54d5a89a397bffb5c9fa8302a94))

## [1.0.0-beta.3.20](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.19...v1.0.0-beta.3.20) (2026-07-06)

## [1.0.0-beta.3.19](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.18...v1.0.0-beta.3.19) (2026-07-06)

### Bug Fixes

* 修正 Sophia Tina 报表生成格式 ([21cad52](http://172.16.48.208:3001/luenthai-ai/TOS/commit/21cad5280a43188beda789adb1a5b3e022ac5b8d))

## [1.0.0-beta.3.18](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.17...v1.0.0-beta.3.18) (2026-07-06)

### Bug Fixes

* 修复 Sophia Tina Factory Price 表头识别 ([209b36e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/209b36e3a6f11761e0a3831b03ad668d8bcf76ae))

## [1.0.0-beta.3.17](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.16...v1.0.0-beta.3.17) (2026-07-06)

### Bug Fixes

* 箱单审批后确认签核 ([87f6454](http://172.16.48.208:3001/luenthai-ai/TOS/commit/87f64541a5ac957e9f6ad3c7a8417c865a622191))

## [1.0.0-beta.3.16](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.15...v1.0.0-beta.3.16) (2026-07-06)

### Bug Fixes

* 收敛箱单下载审批链路 ([d0da03f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d0da03f04ac951bacfa381a59729de9d3e72df44))

## [1.0.0-beta.3.15](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.14...v1.0.0-beta.3.15) (2026-07-06)

### Bug Fixes

* 放宽自动化模块热更新等待时间 ([0d93197](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0d9319716e839e6fcd5ed38e7383bc70b2ddee7c))

## [1.0.0-beta.3.14](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.13...v1.0.0-beta.3.14) (2026-07-06)

### Bug Fixes

* 箱单下载前先审批详情页 ([b56e8df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b56e8dfa88063e939c39d849f889d90c7bab7a01))
* 箱单下载必须先点击审批 ([f3c0bbf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f3c0bbfc5c198836b432abcc06eb96a1a8c0c6f5))

## [1.0.0-beta.3.13](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.12...v1.0.0-beta.3.13) (2026-07-06)

### Bug Fixes

* 更新 iPlex 目标表上传标题 ([0de22a8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0de22a8d94c33158f0a107fd7827688506bad1e0))

## [1.0.0-beta.3.12](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.11...v1.0.0-beta.3.12) (2026-07-06)

### Features

* archive Xinlongtai preview PDFs ([e509c7d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e509c7da350f02bceb0555010245f0cd3fdb068b))

## [1.0.0-beta.3.11](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.10...v1.0.0-beta.3.11) (2026-07-06)

## [1.0.0-beta.3.10](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.9...v1.0.0-beta.3.10) (2026-07-04)

### Features

* 完善自动化模块与PDF重排流程 ([2b6d6a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2b6d6a72a5c39e95298b897ffbacd18aa3533393))
* 添加 Jason Result Set Excel 模块 ([9981ef9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9981ef9e057bb7c193f5cf5e64a8355184f24f48))

### Bug Fixes

* 修复 Jason 手动重排结果下载 ([099452b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/099452b45bed5d42c7fe2a883af9efd2defa2418))
* 补充自动化页面英文翻译 ([09aab49](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09aab49fb32dd32adfac52766f3a69ec28470761))

## [1.0.0-beta.3.9](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.8...v1.0.0-beta.3.9) (2026-07-04)

## [1.0.0-beta.3.8](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.7...v1.0.0-beta.3.8) (2026-07-04)

### Features

* 完善自动化多模块执行体验 ([4cbaefa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cbaefae733466418bd640da2c6a14bbbc410af8))

### Bug Fixes

* 修复 Sophia Tina Excel 修复提示 ([938ba3e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/938ba3efd92e2331ef822e3584c00855264ca101))
* 修复印尼Form E产地证字段抓取 ([c4ea2a5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c4ea2a57fa7e491b6c0f8a2d0cb8a47feea2cc5a))
* 修正 Sophia Tina 报表生成逻辑 ([94c8556](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94c85564698bc6ec672220e2765a62333aa9e3c6))
* 根治版本更新缓存不同步 ([baee935](http://172.16.48.208:3001/luenthai-ai/TOS/commit/baee9352f715a21704dbbd2b6907abd16fc8dd74))
* 调整 Eric 核对结果表输出 ([38b9fbe](http://172.16.48.208:3001/luenthai-ai/TOS/commit/38b9fbeefce1819952e37eda79a8b04fc2844691))
* 调整 iPlex 数据核对表文案 ([4737c64](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4737c6406918e94497d6e33e0252c03990b44c5d))
* 调整 Sophia Tina 后续分析表 ([20c4e5b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/20c4e5b59ce6fa308a66185ffd65ce058e1d6434))

## [1.0.0-beta.3.7](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.6...v1.0.0-beta.3.7) (2026-07-03)

### Bug Fixes

* 修复Sophia国家分析汇总表 ([e3e9a3e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3e9a3ea9ce7d8ef9cfa6169366ddd33f2f8b4ae))

## [1.0.0-beta.3.6](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.5...v1.0.0-beta.3.6) (2026-07-03)

### Bug Fixes

* 优化服务器部署构建流程 ([41d400d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/41d400d845a69ad43c03f834bc1c3b490522b64f))

## [1.0.0-beta.3.5](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.4...v1.0.0-beta.3.5) (2026-07-03)

### Features

* 完善自动化模块页面体验 ([9f9197d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9f9197d9dc33413469ede5d025e735c81d9359cb))

### Bug Fixes

* 修复后端历史与自动化存储检查 ([768da4b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/768da4b8a71880e5c7bbd36001ceb90e9e4c2bba))
* 修复自动化账号档案初始化报错 ([c0742ab](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c0742ab91128af2ccb3e7857296a8adb8b5e4a54))
* 原子同步 semantic-release 版本历史 ([2703e9d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2703e9d7551da007487277828a11ebaa61c72c3d))
* 同步版本更新后端默认记录 ([f729a28](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f729a28ff25602c150a5aa9c873ac9a813396a83))
* 完善小助手启动与 Infor Nexus 桥接 ([025a538](http://172.16.48.208:3001/luenthai-ai/TOS/commit/025a538d70900d2af487cde3cd711cf31515729c))
* 完善英文界面文案 ([37fa852](http://172.16.48.208:3001/luenthai-ai/TOS/commit/37fa85278e0c522469b2e5582a257524d1beaa1c))
* 放宽本机执行器启动等待时间 ([9ed1d51](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ed1d512b0b8ba6b2aaa89764b87e7745f7cfcc8))
* 调整 PRODUCTION 补入行显示 ([ffd6576](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ffd65762b8a38e554b90ba57cc57b1f26c4cd042))

## [1.0.0-beta.3.4](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.3...v1.0.0-beta.3.4) (2026-07-03)

### Bug Fixes

* 调整 Jane PRODUCTION 核对输出 ([6a242f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6a242f9dfbc60ab3dddd893fe1c56ac321cf2465))

## [1.0.0-beta.3.3](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.2...v1.0.0-beta.3.3) (2026-07-03)

### Bug Fixes

* 修复首页历史记录脏数据崩溃 ([1513884](http://172.16.48.208:3001/luenthai-ai/TOS/commit/151388443582c2cd4dfcb6cc3a43c6dac4b9b4ae))
* 同步当前版本发布历史 ([ca3e5a4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca3e5a46594151ef001405b85c23334c5cfdba03))

## [1.0.0-beta.3.2](http://172.16.48.208:3001/luenthai-ai/TOS/compare/v1.0.0-beta.3.1...v1.0.0-beta.3.2) (2026-07-03)

### Bug Fixes

* 修复 Excel 当前结果下载路径 ([8fe7203](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8fe72036c6d89e07bc264a92361f3a5e10f35744))
* 修复 semantic-release beta.3 预发布版本格式 ([86665e9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86665e975c6f6ed661b6c7741ff3c3e3a24e205b))
* 修复主线检查失败 ([8a57111](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a5711141dbbacdff9542d48755f47bb77fe14cb))
* 兼容历史结果模块别名 ([04cf31a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/04cf31ab960bc15a83b91729159e2afa2379d2f7))
* 同步当前版本记录兜底 ([135f6e5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/135f6e59b08b72375465cf22bad3668730202edf))
* 恢复 Jane PRODUCTION 旧检查 ([3312a5f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3312a5f338e304e326e08177252e54b8ba203d51))

## 1.0.0-beta.3.1 (2026-07-02)

### Features

* add helper and installer update panels ([95ddc7c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95ddc7cbb692bb040f6c44410d53f26f49f11b97))
* add installer fallback download release flow ([e4f700a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4f700ab87ff2cc8ad2856f38983c8f4d2a1f393))
* add Jane BOM and outbound compare ([1343d9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1343d9c26d16d0c92c8f5e117faedcb8ea13a290))
* add Jane BOM summary module ([7df82b6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7df82b61f9adecd7098a7407485bd962aba2211f))
* add legacy router for it_invoice_pdf_reorder and backend port discovery ([1ae6863](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ae686371d7991cec11c7064663ce2cbe20a5e26))
* add PO auto download workflow ([18799c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/18799c1e2e2a6070781b00f124ce7945f98a6539))
* add shipping 2 bulk automation flows ([6f75b5a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f75b5a20916f4eb9d697ef26cd289ffaa54e367))
* add shipping PO Excel automation ([f550eeb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f550eebc91cf8a86a9f66024bb42297668850462))
* adidas材料收集器页面全面重构 — 毛玻璃Hero、shimmer卡片、脉冲时间线、操作提示区 ([0a313cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0a313cfa1cbbf5208bc2e777c2b56668f820c252))
* analyze captured automation requests ([733f21c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/733f21c4e909341eee62041e2f67ce20c298a13d))
* apply shipping equipment changes per PO ([f2ab811](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2ab8116f1c7de3beae8eafb61ddad0b6645d90c))
* beautify sidebar navigation with per-module icons and left accent bar ([8b83004](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b83004685afd60a32605be4b2ac7fb1da9f6c7b))
* confirm shipping PO entries ([0f1f3df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1f3df3e285635d0c44f61b3fcafb3b6cd4ef59))
* extend shipping create shipment flow ([af47aec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af47aec209ab1f4d22d32dcad3e63e10af576131))
* guard unsupported automation run modes ([a4786fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a4786fcc3135c0992cd32334941f9b6e4721298f))
* Jane-SAP/Eric列表页全面美化 — 毛玻璃Hero、shimmer色条、渐变图标、优雅卡片 ([3288ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3288ffbe1074d4052511c7ff7ea354a02daab823))
* refine Jane navigation and settings release UI ([3162602](http://172.16.48.208:3001/luenthai-ai/TOS/commit/316260218e67978ee74df3d655e0ea2e31a35e1a))
* shipping执行器配置和server更新 ([6526a43](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6526a43dfc7268471685ef4ea66174311026b866))
* shipping自动化server增强 ([b02698f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b02698fc8a014f02ba79893537a243d28056857b))
* store automation assets in MinIO ([66d9386](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66d938647cb46501ee68954c028e0046928c366b))
* support Jane BOM summary compare ([86bf467](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86bf4677d6bf16b62e3da7cd7dc1d58f866e5ec8))
* update automation workflows and dashboard ([4cfcb70](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cfcb70011f84c04df4746dca23bc2cb06e433ed))
* update automation workflows and versioned installers ([4267f6e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4267f6e4d84cd323933277d806533a3e4991a53f))
* update invoice reorder module, web automation, and shipping automation ([73cac3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73cac3c4423c15b323f5139c2b510bc685577dab))
* update wandai shipping templates and labels ([8ab2fdd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8ab2fdd1b2af72be9e3306ef72c8ee6742d08e09))
* 优化 Jane BOM 汇总排序高亮 ([a533404](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a533404c0ea2fc7992c89ab70c423a1c367bae34))
* 优化前端模块显示 ([09bd61a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09bd61a397b0488987de61d99620450b77c77edb))
* 场景执行页全面重构 — 毛玻璃Hero、渐变图标、teal主题色、优雅动画 ([1bea0e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bea0e65f3d300e9091a3cfc36d25889b3d2165d))
* 增加Jessca对账诊断 ([f0682ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f0682ed89b61a3632da3c981b3f668e0b68e3a6b))
* 增强 ticket 归属请求诊断 ([c604055](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c60405532f478c4ea88cbe7c75f762dc50793add))
* 完善自动化存储与小助手离线安装 ([97060bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97060bdb58efbb4b4eb088a63ee89e1f0895df8e))
* 完善自动化断点续跑与执行档案 ([54de2d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54de2d24f7db5c72526e8a710ef2506ff35e6b47))
* 导航栏名称加上Sophia标识 + shipping自动化跟进 ([ee098af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee098af115d2c74c2ad6793ad6dadc0f83625e24))
* 扩展 Jessca TC INV 费用核对 ([39510c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/39510c70b321f081cedad166c5ba602a05a91b67))
* 扩展Jessica对账Packing List核对 ([713aeb3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/713aeb34462eb59d176352b47c8351515fb7d64d))
* 接入 Koi 后台壳并完善自动化模块 ([6e2b796](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6e2b796ad12aaff7a2247d920da11336185edc8b))
* 接入 TOS 桌面安装包下载 ([b287039](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b28703987c08346c4f78ec8848dcd8e9ed721ccb))
* 接入网页自动化主入口 ([54a1fa7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54a1fa76e86f0bbeff67e1d0879d0de2bce190da))
* 支持 Jessca TC INV PDF 核对 ([4caf778](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4caf77843e75f49253fbd5bf45b5fdf990f2a02f))
* 支持产地证PDF OCR核对 ([75c7da0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/75c7da0fe11d9f2a47f1f1228b41609f039f4e3d))
* 支持产地证批量多Sheet核对 ([6f30913](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f309132aeb7116123c16519c65793b9fc03ca14))
* 支持自动化模块热更新 ([1fdccd7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fdccd7ec7e455d9e89b0fc90901767e0600cc73))
* 收口系统接口后端契约 ([bf449da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bf449da903d362a7c66457eaf4cad2e4cfa7e980))
* 新增 TOS 完整安装包链路 ([5d63b1e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5d63b1ebb21dd1565db0e6de4c8dc0b787a6e8a5))
* 更新 Jane PRODUCTION 核对 ([5ab6a75](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ab6a75ef0efc7848b2561034f467cd777114a71))
* 更新Sophia Tina报表生成 ([d094f6f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d094f6fff12e559101c3209b1f341dc7f027d964))
* 添加 Draft 与 Packing List 核对模块 ([1054c0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1054c0e83563d67ff9b3e88f4d26f45c53a7cd3a))
* 添加 Draft 箱数英文列 ([1f9c832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1f9c832073cce43ed22104b1bca92f2fff83303e))
* 添加 Excel 个人历史结果页 ([e0df1de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e0df1dec44bd1fbf20e76924d2d932422e51ea50))
* 添加 Excel 历史结果下载 ([09db332](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09db332eb790d7e4e20df9cbd310ed7eae205542))
* 添加 Web 端版本公告弹窗链路 ([9bde9f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9bde9f9439d049ac32c37cad0656a0e986c89ee5))
* 添加Excel上传备份 ([2fde0fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2fde0fa00e2d3ee18cb3aeca4321f313722acec0))
* 添加iPlex核对与批次更新提示 ([ca0262e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca0262e92baab88ad8dd2172ea48e1de02bc5bf8))
* 添加PO自动下载账号筛选 ([94520f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94520f7b19e2a0e5b1d0f5ab7e48989dd9539959))
* 添加TMS财务表格数据处理模块 ([66ad377](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ad37720a5d02020d0a4c359338ee4c6b73f8e9))
* 添加本地自动化凭据保存 ([4bb35de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb35dece64ac8450694086552e428a51692eb37))
* 添加混合后端开发模式 ([3678d2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3678d2c1a407383d0024e89241de66c6c1862849))
* 添加版本发布档案记录链路 ([8b72c74](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b72c74d1947143fe3a046d48c44d9857403c57e))
* 添加版本更新提示弹窗 ([0bfe791](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0bfe7912f9993ac5514199a598f8cb73b005cf00))
* 添加自动化版本发布链路 ([aa2f7f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/aa2f7f711490dce941627c9d55b4be19999fcb21))
* 添加通用 Excel 模板映射测试模块 ([03139fb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/03139fb392fb190cfafdbb06c9430e832802756b))
* 源码化IT发票PDF重排页面 ([7d55d16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d55d1678f250fcc322d75fa17fe4be80fadad75))
* 系统设置语言切换下拉框美化 — 自定义dropdown、圆角、动画 ([6425875](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6425875091f804d41ff4c9eba7cba56e481fa94b))
* 系统设置页面全面美化 — 毛玻璃Hero、渐变图标卡片、优雅配色 ([50eae61](http://172.16.48.208:3001/luenthai-ai/TOS/commit/50eae61e90abb1a648459b81e1e46f426f81b091))
* 统一 Jason 模块前后端入口 ([53d86f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/53d86f76800b84c2c8af46971b09dfc98d74f5c5))
* 统一Excel处理页样式 ([492c0bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/492c0bbeb0fbccfe713dc696d0a668c3c6db5112))
* 自动化模块静默预更新与箱单下载优化 ([5687ead](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5687eadb465550633244b726fc3b0cd7eb153f70))
* 自动化试验区更名为浏览器自动化，图标改为globe ([678863c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/678863c4bd91f5c76e74caa76a761065700a2b38))
* 补齐自动化页面和设置页改版 ([b873dcc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b873dccb133049a7c0971b3a4bcda4f08ddbc367))
* 调整 Eric Infornexus 前端入口 ([8a871cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a871cb68f1093358c7612dd64b4c109dcd7203b))
* 调整 Eric Infornexus 前端入口 ([c30c2a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c30c2a3fe638bea1aa058f63248eafffd2959da1))
* 调整 Jessca TC INV 核对表 ([8c94ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8c94ffb14ef2e4d6783d4586e6ca1ec1b6c758f5))
* 调整业务模块导航归属 ([73f0373](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73f0373b0ec26dd680f4b29454cd2a6da38e5628))
* 调整数据核对与 Jane 自动化入口 ([0f4f43c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f4f43cfd60ec74229d6abbdccd60fc73eb114f1))
* 重建 Work Sales 数据写入 ([a413676](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a413676afc0a0a1251d33aca84ed1cbcc9cd343f))
* 重构内销对账表回填流程 ([1a2a128](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a2a128e0ebcee9f7ae7e8eeb18af7346bd843ef))
* 重构左侧导航为自适应三级结构（人名→分类→功能） ([15e7f34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15e7f34dd2db1bd948e1054ae5e7c05c36ef9543))
* 重构系统设置与版本更新入口 ([3fc2a23](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3fc2a23860eca21623d8fdf4a83b0b8527e34830))

### Bug Fixes

* align Eric YTIC reconciliation output ([b66e624](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b66e6249bac0ab7cade82a9bae475c5f539a9212))
* align release latest version and package excludes ([1fba7c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fba7c7a0f3c763854c60a32e54ccea403f55245))
* block unwired capture run mode ([c2c479d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c2c479dc1ed04c492ea53d5c17a27d80c23299e8))
* clarify automation run mode guards ([5e0b227](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5e0b227ee40a4846ade628ad57c34f962f51e3fd))
* complete English UI release ([9ec090a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ec090af1eac183911da391e7858fc155d3f307d))
* continue shipping flow after row errors ([ed7a0b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed7a0b00b1b793c283a369d53243efa9e599c472))
* defer shipping create-shipment stage ([bfb3327](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bfb332749596b20ed79f1c6b7c27ea6267dfcfe4))
* enforce Sophia price priority ([eb753c4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/eb753c45207659500c76389e81486b752c42aecd))
* force shipment scan mode selection ([1cdb826](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1cdb82615318d023d6f82554589faaa6ebe301bc))
* handle shipment scan dialog flow ([a80f2a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a80f2a7ecd7ab070719f0e73971e1243f9c52b55))
* harden network sanitizer checks ([73b06b9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73b06b9eacbb8cdba5785b62b198f9170981c551))
* harden shipping apply step ([ebf3d17](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ebf3d1728ff28ae3808c305a5e97faec3a4f275e))
* hero层级提升至z-index:10，下拉框不被版本卡片遮挡 ([8838024](http://172.16.48.208:3001/luenthai-ai/TOS/commit/88380245da41e700f0b0b90345df8960cd5bf85b))
* Jane-SAP和Eric-Infornexus卡片网格统一为3列 ([9013813](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90138133a58d50fa4c079454cb202b5fce0527a4))
* limit Eric reconciliation workbook sheets ([239e8a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/239e8a99d44283c1bd46a8bef15c6a291ef77bb7))
* pass shipment scan action to shipping workflow ([5693b13](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5693b13c01d1e7060242551f0b4e13fe6fcb10c5))
* prevent nested electron build artifacts ([89ecc0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/89ecc0be2d6f38708cf5ead512829c386421adba))
* rebuild backend runtime for TOS releases ([e8021eb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8021eb3c0675c768a07874e4f1999a4bec8aba5))
* redact top-level array payloads ([37deb89](http://172.16.48.208:3001/luenthai-ai/TOS/commit/37deb89dd2cb74d214827bcac3990ccfa577d7e4))
* rename invoice download nav label ([b01ad9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b01ad9c938757e410c72c8f7e217eaf45c010973))
* rename PO download UI to invoice ([598c80d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/598c80d12864f00c5be6890b34b6ca424ce037ca))
* scope shipment action override to Xinlongtai ([e3e7dfa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3e7dfabb261e92b9386eea859d644981a76dd4e))
* selectLang类型修正为AppLanguage，修复TS2322 ([595b6bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/595b6bb2b592538949409ef3a650fd0068db4ac3))
* send Xinlongtai automation id to executor ([844f6ea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/844f6ea5ece625bced602e24cf178fc00d8fc203))
* speed up web automation ui flow ([becc371](http://172.16.48.208:3001/luenthai-ai/TOS/commit/becc371d018f4b1125e1ef1c9b8c26cc10586646))
* stabilize automation excel drag drop ([663266c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/663266c767a4a565bd44cbad26b09d9dad15829a))
* stabilize automation helper installer download ([15db020](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15db0206967078c14e9365148bbeea49744f1749))
* stabilize shipping automation and electron file drops ([3a569f3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a569f35a9df712eb029bddac98f889651034f8b))
* stabilize shipping2 bulk row updates ([737cb69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/737cb69e00bb9959ea308ed34457bc6e6c597ea4))
* submit shipping login immediately ([8f04958](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f049584eea398dab325833c95b2fb56ac020b4d))
* support assign equipment action for Xinlongtai shipping ([12fd07b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12fd07b9fc9a299ad5d3aa3b6ac0b0fb919d6a59))
* sync automation helper runtime version ([f82f7c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f82f7c32405014f70773ef1f91275eb13f0e58f5))
* sync installer manifest and release scripts ([c5c71f0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5c71f02825cce72d6559a9f7aa074d7f7eceba8))
* verify shipment scan radio selection ([b38d1ae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b38d1ae5e7ef19f7fd1cc3fab3cd657ffc7bef5e))
* version installer names and remote release logs ([08905e0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/08905e0f2988b8f11b6bfbd58b3e199c7eecb92d))
* 中文化 TOS 桌面安装向导 ([154793b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/154793b0ea1fdb84fa1f8e41059eaf65cbbb6ee5))
* 仿照小助手修复 TOS 安装目录被清空 ([9d60bb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d60bb6b0d3ee2256ff60011a2c5cf72d3bc08f1))
* 优化 Eric 国家行底色 ([ca25943](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca25943b4873f483a99ab1ea083000609fe769f3))
* 优化 Jane 成品表生成规则 ([51f499a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/51f499a52ce1b3353a0457e2cd0463f289269983))
* 优化 SAP BTP ticket 归属采集 ([cba32f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cba32f9a3065a670046f61c992a94b06a83d35b2))
* 优化 ticket 统计并发和总数提示 ([cb421f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cb421f1a70af42553c56a51861a763f2a84bae7a))
* 优化 ticket 请求诊断与弹窗交互 ([1939964](http://172.16.48.208:3001/luenthai-ai/TOS/commit/193996421a5966b16415c30bb2b011baf5126673))
* 优化 TMS 财务追加处理 ([77d1a3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/77d1a3cfca062cd800e871ec2543c9696ba4c418))
* 优化处理记录和核对结果展示 ([4bd17fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bd17fa4cafa79461adc180ddecc1f95e411ff51))
* 优化浏览器自动化错误提示 ([c7f79d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c7f79d244fa3fd927281a308ee31de010b745aff))
* 优化版本更新记录自动排序 ([7e4a4df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7e4a4df502f6672fcb93556cb2d76183a8644b5a))
* 使用浏览器原生下载安装包 ([85f644c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/85f644c72bb7afee95fe7c0dc7603d9917c2e6e4))
* 使用系统 PowerShell 解压 TOS 安装包 ([ca5c64a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca5c64ae96313b67984e81b8d149088109184563))
* 使用系统 tar 解包 TOS 安装包 ([48b0357](http://172.16.48.208:3001/luenthai-ai/TOS/commit/48b0357f5ff2dcbaa1b980798b154853eaa66fc5))
* 保护小助手更新时的运行任务 ([1643574](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1643574e91452b0a01c4fa10ac88537ef5ecf0bb))
* 修复 adidas Materials 助手打包与版本同步 ([410819b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/410819bea13303a7d8c0c0e2d448ac7365811149))
* 修复 Draft Packing 描述和版本记录 ([69c5db9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/69c5db93683f17a1b62961f68baeb269d3addd98))
* 修复 Draft Packing 旧后端兼容判断 ([6ac7c34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ac7c34a3aef5e42e5f1d883e73a899f1c60aa9a))
* 修复 Excel 当前结果下载路径 ([8fe7203](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8fe72036c6d89e07bc264a92361f3a5e10f35744))
* 修复 FTA 产地证字段提取 ([4bb175b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb175b131cea3bcb1b5e1a464c56d2b1c575f52))
* 修复 GitCode 工作流语法 ([72fa825](http://172.16.48.208:3001/luenthai-ai/TOS/commit/72fa825d2ffd2e0782d6c471b830de23c2a519a5))
* 修复 hybrid 默认入口和首页分流 ([0271bb5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0271bb5f56e75ea7c1e84d190413632fd89f6aba))
* 修复 Infor Nexus Invoice 下载登录 ([cd8595b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cd8595b4f602bf90f5e15785d889bb52acb69d1a))
* 修复 Infornexus 手动打开搜索页 ([fe7ea04](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fe7ea04460781fa438e5c279c045d8a9f49a2a97))
* 修复 Infornexus 自动添加搜索框等待 ([f227d6c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f227d6c01f09869d760e05cc09ba0427d50bf45f))
* 修复 Infornexus 自动添加搜索流程 ([d4e6f36](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d4e6f3649bd42eb9b25404ae2615ab996f6a56e6))
* 修复 Jane 数量表款号排序 ([8d2b016](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8d2b0164a84220e1a3d2c8446b2df8f2045c0d77))
* 修复 Jessica invoice 表头解析 ([7f131cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7f131cfc59093a0e942d598592ae1e7d9c41ef01))
* 修复 Jessica 单据核对解析与导航文案 ([9eb36ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9eb36ef18700b9364e9cd3e652f1dba5627380ff))
* 修复 Jessica 参考表诊断归因 ([a0499b7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a0499b73db1718717ca6f2f0a7daba36ae5b1592))
* 修复 Jessica 多箱单 PDF 核对 ([8072bde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8072bdea01e22b47d4cde6d12cba503814e94caa))
* 修复 semantic-release beta.3 预发布版本格式 ([86665e9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86665e975c6f6ed661b6c7741ff3c3e3a24e205b))
* 修复 Shipping 自动化账号与安装包发布流程 ([b3b5ffc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b3b5ffc2b01becd72bc383bb2a1b89c49a4ffb4e))
* 修复 Sophia/Tina 0617 报表字段契约 ([26f74f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/26f74f1fd1814f899dae2a105e19fffd771930ff))
* 修复 TMS 财务上传和 Work Sales 处理 ([66ceef5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ceef52a94a752f268e27d1123b43bf87614b9e))
* 修复 TOS 安装目录为空 ([83625e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83625e6c2555e09e703193aac41162c5dbbad8be))
* 修复iPlex日期序列显示 ([b29356c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b29356c7b2318a998f1380b4bac59092d6d4d0b1))
* 修复Jane排序和网页后端地址 ([bbb79a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bbb79a3e911ea0656929070bb57dfb07314abac6))
* 修复languageOptions.find报错 — computed需.value访问 ([af3c8ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af3c8ed77eea59bca2117477ce19f2b1d6f2e2a6))
* 修复Sophia Tina导出Excel兼容性 ([86af2cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86af2cfd70431dada08463349165cac2b518dfd3))
* 修复主线检查失败 ([8a57111](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a5711141dbbacdff9542d48755f47bb77fe14cb))
* 修复历史结果和下载数据分流 ([7a6c0f8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a6c0f85a9cdc56baa02f326b4d5cbd5395db65a))
* 修复历史结果页下载按钮 ([74e1fca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/74e1fcabb070ec5af77c02f5298f3218bec192b6))
* 修复小助手版本同步 ([d7fcb80](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d7fcb80fc511471cadc5abf0ca264a4c358968f7))
* 修复服务器历史结果归档 ([ef620a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ef620a1c8d8f42803d315fde1bcf6fed06e4466e))
* 修复本地开发入口误用 npm shim ([5551a91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5551a91e560dd273bcb4f9ea1974eac270979416))
* 修复本地自动化执行档案数据源 ([f30b86c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f30b86cdd9a6ef43e98b83d1429558434ba1dc97))
* 修复桌面安装器完整性误判 ([1881021](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1881021d0d7480f456f7273650f9375af7dbbd53))
* 修复版本更新记录排序 ([e909358](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e909358811fc3cb808a30e952486c81ca13e6590))
* 修复版本记录总数与本地后端链路 ([47410c0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/47410c0eb81a2acbf218caf2e166ce5b844d0e0b))
* 修复箱单断点续跑线上接口地址 ([833637e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/833637e363ef13dcf0a2a1ea0a5b565f371bce51))
* 修复自动下载箱单执行器连接状态 ([5ed4781](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed4781c658a9dfa1ca8e64e5e22d68fa71b58b7))
* 修复自动化模块热更新旧进程复用 ([782f4fd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/782f4fd1382bd5e685b53841754714570c7f3e90))
* 修复自动化模板下载错误提示 ([6449259](http://172.16.48.208:3001/luenthai-ai/TOS/commit/644925999b0ded4fd38e370c5fea6c5be497915a))
* 修复自动化账号保存体验 ([936e314](http://172.16.48.208:3001/luenthai-ai/TOS/commit/936e31417eb3f8270814a87622dacefe41a558f9))
* 修复首页 Excel 使用次数统计 ([a2ee53b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a2ee53b05a7ef1171d86fae2cb8e6d78c5681816))
* 兼容历史结果模块别名 ([04cf31a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/04cf31ab960bc15a83b91729159e2afa2379d2f7))
* 内销对账附加费列保持为空 ([8a89a14](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a89a147afc9122f6a747e8d0b13728d1173dbaf))
* 切换自动更新源到 GitHub ([6943783](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6943783e37281a0e32140a4c0874a62654be24ca))
* 同步 Jason PDF 更新记录路径 ([dfaccb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dfaccb63404112fcfc03c2e0c4dc0ea948c3c486))
* 同步当前版本记录兜底 ([135f6e5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/135f6e59b08b72375465cf22bad3668730202edf))
* 同步服务器版本号 ([7d8da22](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d8da22ac680e8f871d207b5e9234591cc00c5c0))
* 同步服务器部署后端数据目录 ([84c4790](http://172.16.48.208:3001/luenthai-ai/TOS/commit/84c4790f0cc68148e750a79ee2825d5576d50778))
* 同步服务器部署版本更新记录 ([988a692](http://172.16.48.208:3001/luenthai-ai/TOS/commit/988a6920aed8100cd460babf3105f4382f76ca44))
* 同步版本记录页面更新 ([28255a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/28255a7cb79e532019928ceaee823ef490499836))
* 场景页返回按钮改为router.back()，修复空白页问题 ([7109728](http://172.16.48.208:3001/luenthai-ai/TOS/commit/710972848040bb36f9ec57d6a0c31c0e617d2ab8))
* 完善后端 API 契约兼容校验 ([e161542](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e161542197c9fa6bd1a39fd29b5fb5893519b255))
* 完善服务器版设置与英文文案 ([19ac90e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/19ac90e44ba883010c12002cdc57b95e1a74c9de))
* 归档 ticket 统计结果文件 ([1c2cec7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c2cec7d8747cac87b8d51b141aa5c4d4a851348))
* 恢复 Jane PRODUCTION 旧检查 ([3312a5f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3312a5f338e304e326e08177252e54b8ba203d51))
* 执行箱单下载前刷新执行器状态 ([535f74a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/535f74a4629c49c43cf445a0e07dbcee07e6cce9))
* 支持上传自动化结果内容归档 ([92d2d59](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92d2d59917ad4463e7bf8643a2aa71bea09d56cf))
* 收口桌面外链打开边界 ([9381fde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9381fdeeadd349dfd665bd6c8716055f6ccedb03))
* 收窄 Eric 核对范围 ([92dafa5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92dafa5f396bbcc67a4adb99abbd6389edd818ea))
* 收紧本地后端和安全边界 ([33a8dcf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/33a8dcf7380a1c6c68f62751e87df3c48effa899))
* 显示 Excel 历史结果下载按钮 ([319d684](http://172.16.48.208:3001/luenthai-ai/TOS/commit/319d68486fb8e756a495d3098b6d1572811e824a))
* 服务端归档 ticket 统计 Excel ([fed8505](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fed85051416437f4dbf575c86659c8eff198c0d1))
* 桌面版连接服务器后端 ([3e99f85](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3e99f85f6a4274306c9d7acd01f2c97dd8e2efba))
* 浏览器环境下导出诊断包按钮增加提示 ([acf8d38](http://172.16.48.208:3001/luenthai-ai/TOS/commit/acf8d3815db17608a95dad732069f985aa2d90f4))
* 浏览器环境导出诊断包改为Toast提示，优化交互体验 ([2c07dba](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2c07dbad46af6316b71f82e6aee8af16544261ad))
* 版本更新记录直连服务器兜底 ([7fe486e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fe486ee550d124d70c9e7c3ef066b8d9c322f1c))
* 移除 GitCode 工作流插件依赖 ([194f02f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/194f02f4df382f55a9cd8b81a52146f14c7406ef))
* 移除overflow:hidden，确保功能按钮完整显示 ([1930c7f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1930c7f46524fe832cb29d02276f10efaedae76e))
* 等待服务器部署服务就绪 ([e774a69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e774a69b31ff6924f207bc102b1c09957f5687b1))
* 等待服务器部署服务就绪 ([591dc6a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/591dc6acb89f5118977d90da7442fcb538f0a91d))
* 精简 Jane SAP 自动化入口 ([2954ec3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2954ec334e2ce157ea0c63b0bb403592c3681a1d))
* 补齐小助手版本发布资产 ([67f84b1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/67f84b1be0ef24dc2956781e928f278f57e9e85f))
* 解耦自动化助手版本 ([a334124](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a334124d71abdaeac71b7ca0a2fad06ace203dbe))
* 设置页显示后端运行版本 ([e8ff08b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8ff08bc9c42dd5d09a2be16b3ba211939dc9537))
* 识别Jessca发票DOC费用 ([a7e61ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e61ef7bc666dbd58bde5a81eb17fe44fc85dd9))
* 语言下拉框置顶、宽度对齐触发器 ([d3c327d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d3c327d8504a47c8c0b23aaa7ff7b52a75dd96cf))
* 调整 Draft Packing 菜单归属 ([92bcb2d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92bcb2de46a6c09d3b612891f5a78554c603d5ab))
* 调整 Eric 核对结果文案 ([869775d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/869775db8dc83ec439c07e10e2d7d9f1247841e8))
* 调整 Gitea 部署脚本检查范围 ([c6cf1d6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6cf1d6ba91f7164367db1047c7c06de96e9b13d))
* 调整 Jane 成品表排序 ([57fbf68](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57fbf683e0e8cda19cb8efdd1468dfc610c04539))
* 调整 Jessca TC INV 核对结果展示 ([1d803ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1d803eff1b5d4c46c999c581cba6db77ce9233a2))
* 调整 Lucia 财务页面文案 ([40e2f0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/40e2f0ebac88ba3647beb1c6f1749a63bb2433f6))
* 调整 TC INV 核对矩阵布局 ([b58c40e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b58c40e83adc43d50f57e501efe93353c0400b31))
* 调整Sophia Tina报表生成逻辑 ([6998d15](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6998d1579505896043e3b94ef8ad02e6d868bfce))
* 调整前端模块文案 ([731d77b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/731d77be526ddf8cd8a89b0d88fb914ff5ebe2a5))
* 运行模式非打包环境下显示'浏览器'替代'开发/预览' ([42d73a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42d73a758eda99f3b7876f6fd4da29c2278dd9a1))
* 返回安装包下载文件大小 ([857e7ff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/857e7ffbf122f8a37bdb0099463cbc1b22174c02))
* 返回自动化归档文件下载地址 ([63d9bf3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/63d9bf37b13431a0319290a428aef7e1091b9eb6))
* 避免版本记录缓存提交循环写入 ([b04b31d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b04b31d8534b8d99518dc963a2ab2e2125f51cac))
* 隐藏浏览器环境更新状态徽标 ([11d5850](http://172.16.48.208:3001/luenthai-ai/TOS/commit/11d5850c82615b2bfd7de3a9d17ee6340652fad8))

## 1.0.0-beta.3.1 (2026-07-02)

### Features

* add helper and installer update panels ([95ddc7c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95ddc7cbb692bb040f6c44410d53f26f49f11b97))
* add installer fallback download release flow ([e4f700a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4f700ab87ff2cc8ad2856f38983c8f4d2a1f393))
* add Jane BOM and outbound compare ([1343d9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1343d9c26d16d0c92c8f5e117faedcb8ea13a290))
* add Jane BOM summary module ([7df82b6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7df82b61f9adecd7098a7407485bd962aba2211f))
* add legacy router for it_invoice_pdf_reorder and backend port discovery ([1ae6863](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ae686371d7991cec11c7064663ce2cbe20a5e26))
* add PO auto download workflow ([18799c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/18799c1e2e2a6070781b00f124ce7945f98a6539))
* add shipping 2 bulk automation flows ([6f75b5a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f75b5a20916f4eb9d697ef26cd289ffaa54e367))
* add shipping PO Excel automation ([f550eeb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f550eebc91cf8a86a9f66024bb42297668850462))
* adidas材料收集器页面全面重构 — 毛玻璃Hero、shimmer卡片、脉冲时间线、操作提示区 ([0a313cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0a313cfa1cbbf5208bc2e777c2b56668f820c252))
* analyze captured automation requests ([733f21c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/733f21c4e909341eee62041e2f67ce20c298a13d))
* apply shipping equipment changes per PO ([f2ab811](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2ab8116f1c7de3beae8eafb61ddad0b6645d90c))
* beautify sidebar navigation with per-module icons and left accent bar ([8b83004](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b83004685afd60a32605be4b2ac7fb1da9f6c7b))
* confirm shipping PO entries ([0f1f3df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1f3df3e285635d0c44f61b3fcafb3b6cd4ef59))
* extend shipping create shipment flow ([af47aec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af47aec209ab1f4d22d32dcad3e63e10af576131))
* guard unsupported automation run modes ([a4786fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a4786fcc3135c0992cd32334941f9b6e4721298f))
* Jane-SAP/Eric列表页全面美化 — 毛玻璃Hero、shimmer色条、渐变图标、优雅卡片 ([3288ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3288ffbe1074d4052511c7ff7ea354a02daab823))
* refine Jane navigation and settings release UI ([3162602](http://172.16.48.208:3001/luenthai-ai/TOS/commit/316260218e67978ee74df3d655e0ea2e31a35e1a))
* shipping执行器配置和server更新 ([6526a43](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6526a43dfc7268471685ef4ea66174311026b866))
* shipping自动化server增强 ([b02698f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b02698fc8a014f02ba79893537a243d28056857b))
* store automation assets in MinIO ([66d9386](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66d938647cb46501ee68954c028e0046928c366b))
* support Jane BOM summary compare ([86bf467](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86bf4677d6bf16b62e3da7cd7dc1d58f866e5ec8))
* update automation workflows and dashboard ([4cfcb70](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cfcb70011f84c04df4746dca23bc2cb06e433ed))
* update automation workflows and versioned installers ([4267f6e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4267f6e4d84cd323933277d806533a3e4991a53f))
* update invoice reorder module, web automation, and shipping automation ([73cac3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73cac3c4423c15b323f5139c2b510bc685577dab))
* update wandai shipping templates and labels ([8ab2fdd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8ab2fdd1b2af72be9e3306ef72c8ee6742d08e09))
* 优化 Jane BOM 汇总排序高亮 ([a533404](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a533404c0ea2fc7992c89ab70c423a1c367bae34))
* 优化前端模块显示 ([09bd61a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09bd61a397b0488987de61d99620450b77c77edb))
* 场景执行页全面重构 — 毛玻璃Hero、渐变图标、teal主题色、优雅动画 ([1bea0e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bea0e65f3d300e9091a3cfc36d25889b3d2165d))
* 增加Jessca对账诊断 ([f0682ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f0682ed89b61a3632da3c981b3f668e0b68e3a6b))
* 增强 ticket 归属请求诊断 ([c604055](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c60405532f478c4ea88cbe7c75f762dc50793add))
* 完善自动化存储与小助手离线安装 ([97060bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97060bdb58efbb4b4eb088a63ee89e1f0895df8e))
* 完善自动化断点续跑与执行档案 ([54de2d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54de2d24f7db5c72526e8a710ef2506ff35e6b47))
* 导航栏名称加上Sophia标识 + shipping自动化跟进 ([ee098af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee098af115d2c74c2ad6793ad6dadc0f83625e24))
* 扩展 Jessca TC INV 费用核对 ([39510c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/39510c70b321f081cedad166c5ba602a05a91b67))
* 扩展Jessica对账Packing List核对 ([713aeb3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/713aeb34462eb59d176352b47c8351515fb7d64d))
* 接入 Koi 后台壳并完善自动化模块 ([6e2b796](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6e2b796ad12aaff7a2247d920da11336185edc8b))
* 接入 TOS 桌面安装包下载 ([b287039](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b28703987c08346c4f78ec8848dcd8e9ed721ccb))
* 接入网页自动化主入口 ([54a1fa7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54a1fa76e86f0bbeff67e1d0879d0de2bce190da))
* 支持 Jessca TC INV PDF 核对 ([4caf778](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4caf77843e75f49253fbd5bf45b5fdf990f2a02f))
* 支持产地证PDF OCR核对 ([75c7da0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/75c7da0fe11d9f2a47f1f1228b41609f039f4e3d))
* 支持产地证批量多Sheet核对 ([6f30913](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f309132aeb7116123c16519c65793b9fc03ca14))
* 支持自动化模块热更新 ([1fdccd7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fdccd7ec7e455d9e89b0fc90901767e0600cc73))
* 收口系统接口后端契约 ([bf449da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bf449da903d362a7c66457eaf4cad2e4cfa7e980))
* 新增 TOS 完整安装包链路 ([5d63b1e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5d63b1ebb21dd1565db0e6de4c8dc0b787a6e8a5))
* 更新 Jane PRODUCTION 核对 ([5ab6a75](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ab6a75ef0efc7848b2561034f467cd777114a71))
* 更新Sophia Tina报表生成 ([d094f6f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d094f6fff12e559101c3209b1f341dc7f027d964))
* 添加 Draft 与 Packing List 核对模块 ([1054c0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1054c0e83563d67ff9b3e88f4d26f45c53a7cd3a))
* 添加 Draft 箱数英文列 ([1f9c832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1f9c832073cce43ed22104b1bca92f2fff83303e))
* 添加 Excel 个人历史结果页 ([e0df1de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e0df1dec44bd1fbf20e76924d2d932422e51ea50))
* 添加 Excel 历史结果下载 ([09db332](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09db332eb790d7e4e20df9cbd310ed7eae205542))
* 添加 Web 端版本公告弹窗链路 ([9bde9f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9bde9f9439d049ac32c37cad0656a0e986c89ee5))
* 添加Excel上传备份 ([2fde0fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2fde0fa00e2d3ee18cb3aeca4321f313722acec0))
* 添加iPlex核对与批次更新提示 ([ca0262e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca0262e92baab88ad8dd2172ea48e1de02bc5bf8))
* 添加PO自动下载账号筛选 ([94520f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94520f7b19e2a0e5b1d0f5ab7e48989dd9539959))
* 添加TMS财务表格数据处理模块 ([66ad377](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ad37720a5d02020d0a4c359338ee4c6b73f8e9))
* 添加本地自动化凭据保存 ([4bb35de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb35dece64ac8450694086552e428a51692eb37))
* 添加混合后端开发模式 ([3678d2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3678d2c1a407383d0024e89241de66c6c1862849))
* 添加版本发布档案记录链路 ([8b72c74](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b72c74d1947143fe3a046d48c44d9857403c57e))
* 添加版本更新提示弹窗 ([0bfe791](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0bfe7912f9993ac5514199a598f8cb73b005cf00))
* 添加自动化版本发布链路 ([aa2f7f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/aa2f7f711490dce941627c9d55b4be19999fcb21))
* 添加通用 Excel 模板映射测试模块 ([03139fb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/03139fb392fb190cfafdbb06c9430e832802756b))
* 源码化IT发票PDF重排页面 ([7d55d16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d55d1678f250fcc322d75fa17fe4be80fadad75))
* 系统设置语言切换下拉框美化 — 自定义dropdown、圆角、动画 ([6425875](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6425875091f804d41ff4c9eba7cba56e481fa94b))
* 系统设置页面全面美化 — 毛玻璃Hero、渐变图标卡片、优雅配色 ([50eae61](http://172.16.48.208:3001/luenthai-ai/TOS/commit/50eae61e90abb1a648459b81e1e46f426f81b091))
* 统一 Jason 模块前后端入口 ([53d86f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/53d86f76800b84c2c8af46971b09dfc98d74f5c5))
* 统一Excel处理页样式 ([492c0bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/492c0bbeb0fbccfe713dc696d0a668c3c6db5112))
* 自动化模块静默预更新与箱单下载优化 ([5687ead](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5687eadb465550633244b726fc3b0cd7eb153f70))
* 自动化试验区更名为浏览器自动化，图标改为globe ([678863c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/678863c4bd91f5c76e74caa76a761065700a2b38))
* 补齐自动化页面和设置页改版 ([b873dcc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b873dccb133049a7c0971b3a4bcda4f08ddbc367))
* 调整 Eric Infornexus 前端入口 ([8a871cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a871cb68f1093358c7612dd64b4c109dcd7203b))
* 调整 Eric Infornexus 前端入口 ([c30c2a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c30c2a3fe638bea1aa058f63248eafffd2959da1))
* 调整 Jessca TC INV 核对表 ([8c94ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8c94ffb14ef2e4d6783d4586e6ca1ec1b6c758f5))
* 调整业务模块导航归属 ([73f0373](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73f0373b0ec26dd680f4b29454cd2a6da38e5628))
* 调整数据核对与 Jane 自动化入口 ([0f4f43c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f4f43cfd60ec74229d6abbdccd60fc73eb114f1))
* 重建 Work Sales 数据写入 ([a413676](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a413676afc0a0a1251d33aca84ed1cbcc9cd343f))
* 重构内销对账表回填流程 ([1a2a128](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a2a128e0ebcee9f7ae7e8eeb18af7346bd843ef))
* 重构左侧导航为自适应三级结构（人名→分类→功能） ([15e7f34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15e7f34dd2db1bd948e1054ae5e7c05c36ef9543))
* 重构系统设置与版本更新入口 ([3fc2a23](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3fc2a23860eca21623d8fdf4a83b0b8527e34830))

### Bug Fixes

* align Eric YTIC reconciliation output ([b66e624](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b66e6249bac0ab7cade82a9bae475c5f539a9212))
* align release latest version and package excludes ([1fba7c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fba7c7a0f3c763854c60a32e54ccea403f55245))
* block unwired capture run mode ([c2c479d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c2c479dc1ed04c492ea53d5c17a27d80c23299e8))
* clarify automation run mode guards ([5e0b227](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5e0b227ee40a4846ade628ad57c34f962f51e3fd))
* complete English UI release ([9ec090a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ec090af1eac183911da391e7858fc155d3f307d))
* continue shipping flow after row errors ([ed7a0b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed7a0b00b1b793c283a369d53243efa9e599c472))
* defer shipping create-shipment stage ([bfb3327](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bfb332749596b20ed79f1c6b7c27ea6267dfcfe4))
* enforce Sophia price priority ([eb753c4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/eb753c45207659500c76389e81486b752c42aecd))
* force shipment scan mode selection ([1cdb826](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1cdb82615318d023d6f82554589faaa6ebe301bc))
* handle shipment scan dialog flow ([a80f2a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a80f2a7ecd7ab070719f0e73971e1243f9c52b55))
* harden network sanitizer checks ([73b06b9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73b06b9eacbb8cdba5785b62b198f9170981c551))
* harden shipping apply step ([ebf3d17](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ebf3d1728ff28ae3808c305a5e97faec3a4f275e))
* hero层级提升至z-index:10，下拉框不被版本卡片遮挡 ([8838024](http://172.16.48.208:3001/luenthai-ai/TOS/commit/88380245da41e700f0b0b90345df8960cd5bf85b))
* Jane-SAP和Eric-Infornexus卡片网格统一为3列 ([9013813](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90138133a58d50fa4c079454cb202b5fce0527a4))
* limit Eric reconciliation workbook sheets ([239e8a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/239e8a99d44283c1bd46a8bef15c6a291ef77bb7))
* pass shipment scan action to shipping workflow ([5693b13](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5693b13c01d1e7060242551f0b4e13fe6fcb10c5))
* prevent nested electron build artifacts ([89ecc0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/89ecc0be2d6f38708cf5ead512829c386421adba))
* rebuild backend runtime for TOS releases ([e8021eb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8021eb3c0675c768a07874e4f1999a4bec8aba5))
* redact top-level array payloads ([37deb89](http://172.16.48.208:3001/luenthai-ai/TOS/commit/37deb89dd2cb74d214827bcac3990ccfa577d7e4))
* rename invoice download nav label ([b01ad9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b01ad9c938757e410c72c8f7e217eaf45c010973))
* rename PO download UI to invoice ([598c80d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/598c80d12864f00c5be6890b34b6ca424ce037ca))
* scope shipment action override to Xinlongtai ([e3e7dfa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3e7dfabb261e92b9386eea859d644981a76dd4e))
* selectLang类型修正为AppLanguage，修复TS2322 ([595b6bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/595b6bb2b592538949409ef3a650fd0068db4ac3))
* send Xinlongtai automation id to executor ([844f6ea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/844f6ea5ece625bced602e24cf178fc00d8fc203))
* speed up web automation ui flow ([becc371](http://172.16.48.208:3001/luenthai-ai/TOS/commit/becc371d018f4b1125e1ef1c9b8c26cc10586646))
* stabilize automation excel drag drop ([663266c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/663266c767a4a565bd44cbad26b09d9dad15829a))
* stabilize automation helper installer download ([15db020](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15db0206967078c14e9365148bbeea49744f1749))
* stabilize shipping automation and electron file drops ([3a569f3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a569f35a9df712eb029bddac98f889651034f8b))
* stabilize shipping2 bulk row updates ([737cb69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/737cb69e00bb9959ea308ed34457bc6e6c597ea4))
* submit shipping login immediately ([8f04958](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f049584eea398dab325833c95b2fb56ac020b4d))
* support assign equipment action for Xinlongtai shipping ([12fd07b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12fd07b9fc9a299ad5d3aa3b6ac0b0fb919d6a59))
* sync automation helper runtime version ([f82f7c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f82f7c32405014f70773ef1f91275eb13f0e58f5))
* sync installer manifest and release scripts ([c5c71f0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5c71f02825cce72d6559a9f7aa074d7f7eceba8))
* verify shipment scan radio selection ([b38d1ae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b38d1ae5e7ef19f7fd1cc3fab3cd657ffc7bef5e))
* version installer names and remote release logs ([08905e0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/08905e0f2988b8f11b6bfbd58b3e199c7eecb92d))
* 中文化 TOS 桌面安装向导 ([154793b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/154793b0ea1fdb84fa1f8e41059eaf65cbbb6ee5))
* 仿照小助手修复 TOS 安装目录被清空 ([9d60bb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d60bb6b0d3ee2256ff60011a2c5cf72d3bc08f1))
* 优化 Eric 国家行底色 ([ca25943](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca25943b4873f483a99ab1ea083000609fe769f3))
* 优化 Jane 成品表生成规则 ([51f499a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/51f499a52ce1b3353a0457e2cd0463f289269983))
* 优化 SAP BTP ticket 归属采集 ([cba32f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cba32f9a3065a670046f61c992a94b06a83d35b2))
* 优化 ticket 统计并发和总数提示 ([cb421f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cb421f1a70af42553c56a51861a763f2a84bae7a))
* 优化 ticket 请求诊断与弹窗交互 ([1939964](http://172.16.48.208:3001/luenthai-ai/TOS/commit/193996421a5966b16415c30bb2b011baf5126673))
* 优化 TMS 财务追加处理 ([77d1a3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/77d1a3cfca062cd800e871ec2543c9696ba4c418))
* 优化处理记录和核对结果展示 ([4bd17fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bd17fa4cafa79461adc180ddecc1f95e411ff51))
* 优化浏览器自动化错误提示 ([c7f79d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c7f79d244fa3fd927281a308ee31de010b745aff))
* 优化版本更新记录自动排序 ([7e4a4df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7e4a4df502f6672fcb93556cb2d76183a8644b5a))
* 使用浏览器原生下载安装包 ([85f644c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/85f644c72bb7afee95fe7c0dc7603d9917c2e6e4))
* 使用系统 PowerShell 解压 TOS 安装包 ([ca5c64a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca5c64ae96313b67984e81b8d149088109184563))
* 使用系统 tar 解包 TOS 安装包 ([48b0357](http://172.16.48.208:3001/luenthai-ai/TOS/commit/48b0357f5ff2dcbaa1b980798b154853eaa66fc5))
* 保护小助手更新时的运行任务 ([1643574](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1643574e91452b0a01c4fa10ac88537ef5ecf0bb))
* 修复 adidas Materials 助手打包与版本同步 ([410819b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/410819bea13303a7d8c0c0e2d448ac7365811149))
* 修复 Draft Packing 描述和版本记录 ([69c5db9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/69c5db93683f17a1b62961f68baeb269d3addd98))
* 修复 Draft Packing 旧后端兼容判断 ([6ac7c34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ac7c34a3aef5e42e5f1d883e73a899f1c60aa9a))
* 修复 FTA 产地证字段提取 ([4bb175b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb175b131cea3bcb1b5e1a464c56d2b1c575f52))
* 修复 GitCode 工作流语法 ([72fa825](http://172.16.48.208:3001/luenthai-ai/TOS/commit/72fa825d2ffd2e0782d6c471b830de23c2a519a5))
* 修复 hybrid 默认入口和首页分流 ([0271bb5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0271bb5f56e75ea7c1e84d190413632fd89f6aba))
* 修复 Infor Nexus Invoice 下载登录 ([cd8595b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cd8595b4f602bf90f5e15785d889bb52acb69d1a))
* 修复 Infornexus 手动打开搜索页 ([fe7ea04](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fe7ea04460781fa438e5c279c045d8a9f49a2a97))
* 修复 Infornexus 自动添加搜索框等待 ([f227d6c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f227d6c01f09869d760e05cc09ba0427d50bf45f))
* 修复 Infornexus 自动添加搜索流程 ([d4e6f36](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d4e6f3649bd42eb9b25404ae2615ab996f6a56e6))
* 修复 Jane 数量表款号排序 ([8d2b016](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8d2b0164a84220e1a3d2c8446b2df8f2045c0d77))
* 修复 Jessica invoice 表头解析 ([7f131cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7f131cfc59093a0e942d598592ae1e7d9c41ef01))
* 修复 Jessica 单据核对解析与导航文案 ([9eb36ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9eb36ef18700b9364e9cd3e652f1dba5627380ff))
* 修复 Jessica 参考表诊断归因 ([a0499b7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a0499b73db1718717ca6f2f0a7daba36ae5b1592))
* 修复 Jessica 多箱单 PDF 核对 ([8072bde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8072bdea01e22b47d4cde6d12cba503814e94caa))
* 修复 Shipping 自动化账号与安装包发布流程 ([b3b5ffc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b3b5ffc2b01becd72bc383bb2a1b89c49a4ffb4e))
* 修复 Sophia/Tina 0617 报表字段契约 ([26f74f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/26f74f1fd1814f899dae2a105e19fffd771930ff))
* 修复 TMS 财务上传和 Work Sales 处理 ([66ceef5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ceef52a94a752f268e27d1123b43bf87614b9e))
* 修复 TOS 安装目录为空 ([83625e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83625e6c2555e09e703193aac41162c5dbbad8be))
* 修复iPlex日期序列显示 ([b29356c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b29356c7b2318a998f1380b4bac59092d6d4d0b1))
* 修复Jane排序和网页后端地址 ([bbb79a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bbb79a3e911ea0656929070bb57dfb07314abac6))
* 修复languageOptions.find报错 — computed需.value访问 ([af3c8ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af3c8ed77eea59bca2117477ce19f2b1d6f2e2a6))
* 修复Sophia Tina导出Excel兼容性 ([86af2cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86af2cfd70431dada08463349165cac2b518dfd3))
* 修复历史结果和下载数据分流 ([7a6c0f8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a6c0f85a9cdc56baa02f326b4d5cbd5395db65a))
* 修复历史结果页下载按钮 ([74e1fca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/74e1fcabb070ec5af77c02f5298f3218bec192b6))
* 修复小助手版本同步 ([d7fcb80](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d7fcb80fc511471cadc5abf0ca264a4c358968f7))
* 修复服务器历史结果归档 ([ef620a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ef620a1c8d8f42803d315fde1bcf6fed06e4466e))
* 修复本地开发入口误用 npm shim ([5551a91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5551a91e560dd273bcb4f9ea1974eac270979416))
* 修复本地自动化执行档案数据源 ([f30b86c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f30b86cdd9a6ef43e98b83d1429558434ba1dc97))
* 修复桌面安装器完整性误判 ([1881021](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1881021d0d7480f456f7273650f9375af7dbbd53))
* 修复版本更新记录排序 ([e909358](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e909358811fc3cb808a30e952486c81ca13e6590))
* 修复版本记录总数与本地后端链路 ([47410c0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/47410c0eb81a2acbf218caf2e166ce5b844d0e0b))
* 修复箱单断点续跑线上接口地址 ([833637e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/833637e363ef13dcf0a2a1ea0a5b565f371bce51))
* 修复自动下载箱单执行器连接状态 ([5ed4781](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed4781c658a9dfa1ca8e64e5e22d68fa71b58b7))
* 修复自动化模块热更新旧进程复用 ([782f4fd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/782f4fd1382bd5e685b53841754714570c7f3e90))
* 修复自动化模板下载错误提示 ([6449259](http://172.16.48.208:3001/luenthai-ai/TOS/commit/644925999b0ded4fd38e370c5fea6c5be497915a))
* 修复自动化账号保存体验 ([936e314](http://172.16.48.208:3001/luenthai-ai/TOS/commit/936e31417eb3f8270814a87622dacefe41a558f9))
* 修复首页 Excel 使用次数统计 ([a2ee53b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a2ee53b05a7ef1171d86fae2cb8e6d78c5681816))
* 兼容历史结果模块别名 ([04cf31a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/04cf31ab960bc15a83b91729159e2afa2379d2f7))
* 内销对账附加费列保持为空 ([8a89a14](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a89a147afc9122f6a747e8d0b13728d1173dbaf))
* 切换自动更新源到 GitHub ([6943783](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6943783e37281a0e32140a4c0874a62654be24ca))
* 同步 Jason PDF 更新记录路径 ([dfaccb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dfaccb63404112fcfc03c2e0c4dc0ea948c3c486))
* 同步当前版本记录兜底 ([135f6e5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/135f6e59b08b72375465cf22bad3668730202edf))
* 同步服务器版本号 ([7d8da22](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d8da22ac680e8f871d207b5e9234591cc00c5c0))
* 同步服务器部署后端数据目录 ([84c4790](http://172.16.48.208:3001/luenthai-ai/TOS/commit/84c4790f0cc68148e750a79ee2825d5576d50778))
* 同步服务器部署版本更新记录 ([988a692](http://172.16.48.208:3001/luenthai-ai/TOS/commit/988a6920aed8100cd460babf3105f4382f76ca44))
* 同步版本记录页面更新 ([28255a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/28255a7cb79e532019928ceaee823ef490499836))
* 场景页返回按钮改为router.back()，修复空白页问题 ([7109728](http://172.16.48.208:3001/luenthai-ai/TOS/commit/710972848040bb36f9ec57d6a0c31c0e617d2ab8))
* 完善后端 API 契约兼容校验 ([e161542](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e161542197c9fa6bd1a39fd29b5fb5893519b255))
* 完善服务器版设置与英文文案 ([19ac90e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/19ac90e44ba883010c12002cdc57b95e1a74c9de))
* 归档 ticket 统计结果文件 ([1c2cec7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c2cec7d8747cac87b8d51b141aa5c4d4a851348))
* 执行箱单下载前刷新执行器状态 ([535f74a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/535f74a4629c49c43cf445a0e07dbcee07e6cce9))
* 支持上传自动化结果内容归档 ([92d2d59](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92d2d59917ad4463e7bf8643a2aa71bea09d56cf))
* 收口桌面外链打开边界 ([9381fde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9381fdeeadd349dfd665bd6c8716055f6ccedb03))
* 收窄 Eric 核对范围 ([92dafa5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92dafa5f396bbcc67a4adb99abbd6389edd818ea))
* 收紧本地后端和安全边界 ([33a8dcf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/33a8dcf7380a1c6c68f62751e87df3c48effa899))
* 显示 Excel 历史结果下载按钮 ([319d684](http://172.16.48.208:3001/luenthai-ai/TOS/commit/319d68486fb8e756a495d3098b6d1572811e824a))
* 服务端归档 ticket 统计 Excel ([fed8505](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fed85051416437f4dbf575c86659c8eff198c0d1))
* 桌面版连接服务器后端 ([3e99f85](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3e99f85f6a4274306c9d7acd01f2c97dd8e2efba))
* 浏览器环境下导出诊断包按钮增加提示 ([acf8d38](http://172.16.48.208:3001/luenthai-ai/TOS/commit/acf8d3815db17608a95dad732069f985aa2d90f4))
* 浏览器环境导出诊断包改为Toast提示，优化交互体验 ([2c07dba](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2c07dbad46af6316b71f82e6aee8af16544261ad))
* 版本更新记录直连服务器兜底 ([7fe486e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fe486ee550d124d70c9e7c3ef066b8d9c322f1c))
* 移除 GitCode 工作流插件依赖 ([194f02f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/194f02f4df382f55a9cd8b81a52146f14c7406ef))
* 移除overflow:hidden，确保功能按钮完整显示 ([1930c7f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1930c7f46524fe832cb29d02276f10efaedae76e))
* 等待服务器部署服务就绪 ([e774a69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e774a69b31ff6924f207bc102b1c09957f5687b1))
* 等待服务器部署服务就绪 ([591dc6a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/591dc6acb89f5118977d90da7442fcb538f0a91d))
* 精简 Jane SAP 自动化入口 ([2954ec3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2954ec334e2ce157ea0c63b0bb403592c3681a1d))
* 补齐小助手版本发布资产 ([67f84b1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/67f84b1be0ef24dc2956781e928f278f57e9e85f))
* 解耦自动化助手版本 ([a334124](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a334124d71abdaeac71b7ca0a2fad06ace203dbe))
* 设置页显示后端运行版本 ([e8ff08b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8ff08bc9c42dd5d09a2be16b3ba211939dc9537))
* 识别Jessca发票DOC费用 ([a7e61ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e61ef7bc666dbd58bde5a81eb17fe44fc85dd9))
* 语言下拉框置顶、宽度对齐触发器 ([d3c327d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d3c327d8504a47c8c0b23aaa7ff7b52a75dd96cf))
* 调整 Draft Packing 菜单归属 ([92bcb2d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92bcb2de46a6c09d3b612891f5a78554c603d5ab))
* 调整 Eric 核对结果文案 ([869775d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/869775db8dc83ec439c07e10e2d7d9f1247841e8))
* 调整 Gitea 部署脚本检查范围 ([c6cf1d6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6cf1d6ba91f7164367db1047c7c06de96e9b13d))
* 调整 Jane 成品表排序 ([57fbf68](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57fbf683e0e8cda19cb8efdd1468dfc610c04539))
* 调整 Jessca TC INV 核对结果展示 ([1d803ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1d803eff1b5d4c46c999c581cba6db77ce9233a2))
* 调整 Lucia 财务页面文案 ([40e2f0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/40e2f0ebac88ba3647beb1c6f1749a63bb2433f6))
* 调整 TC INV 核对矩阵布局 ([b58c40e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b58c40e83adc43d50f57e501efe93353c0400b31))
* 调整Sophia Tina报表生成逻辑 ([6998d15](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6998d1579505896043e3b94ef8ad02e6d868bfce))
* 调整前端模块文案 ([731d77b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/731d77be526ddf8cd8a89b0d88fb914ff5ebe2a5))
* 运行模式非打包环境下显示'浏览器'替代'开发/预览' ([42d73a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42d73a758eda99f3b7876f6fd4da29c2278dd9a1))
* 返回安装包下载文件大小 ([857e7ff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/857e7ffbf122f8a37bdb0099463cbc1b22174c02))
* 返回自动化归档文件下载地址 ([63d9bf3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/63d9bf37b13431a0319290a428aef7e1091b9eb6))
* 避免版本记录缓存提交循环写入 ([b04b31d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b04b31d8534b8d99518dc963a2ab2e2125f51cac))
* 隐藏浏览器环境更新状态徽标 ([11d5850](http://172.16.48.208:3001/luenthai-ai/TOS/commit/11d5850c82615b2bfd7de3a9d17ee6340652fad8))

## 1.0.0-beta.3.1 (2026-07-02)

### Features

* add helper and installer update panels ([95ddc7c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95ddc7cbb692bb040f6c44410d53f26f49f11b97))
* add installer fallback download release flow ([e4f700a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4f700ab87ff2cc8ad2856f38983c8f4d2a1f393))
* add Jane BOM and outbound compare ([1343d9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1343d9c26d16d0c92c8f5e117faedcb8ea13a290))
* add Jane BOM summary module ([7df82b6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7df82b61f9adecd7098a7407485bd962aba2211f))
* add legacy router for it_invoice_pdf_reorder and backend port discovery ([1ae6863](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ae686371d7991cec11c7064663ce2cbe20a5e26))
* add PO auto download workflow ([18799c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/18799c1e2e2a6070781b00f124ce7945f98a6539))
* add shipping 2 bulk automation flows ([6f75b5a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f75b5a20916f4eb9d697ef26cd289ffaa54e367))
* add shipping PO Excel automation ([f550eeb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f550eebc91cf8a86a9f66024bb42297668850462))
* adidas材料收集器页面全面重构 — 毛玻璃Hero、shimmer卡片、脉冲时间线、操作提示区 ([0a313cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0a313cfa1cbbf5208bc2e777c2b56668f820c252))
* analyze captured automation requests ([733f21c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/733f21c4e909341eee62041e2f67ce20c298a13d))
* apply shipping equipment changes per PO ([f2ab811](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2ab8116f1c7de3beae8eafb61ddad0b6645d90c))
* beautify sidebar navigation with per-module icons and left accent bar ([8b83004](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b83004685afd60a32605be4b2ac7fb1da9f6c7b))
* confirm shipping PO entries ([0f1f3df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1f3df3e285635d0c44f61b3fcafb3b6cd4ef59))
* extend shipping create shipment flow ([af47aec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af47aec209ab1f4d22d32dcad3e63e10af576131))
* guard unsupported automation run modes ([a4786fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a4786fcc3135c0992cd32334941f9b6e4721298f))
* Jane-SAP/Eric列表页全面美化 — 毛玻璃Hero、shimmer色条、渐变图标、优雅卡片 ([3288ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3288ffbe1074d4052511c7ff7ea354a02daab823))
* refine Jane navigation and settings release UI ([3162602](http://172.16.48.208:3001/luenthai-ai/TOS/commit/316260218e67978ee74df3d655e0ea2e31a35e1a))
* shipping执行器配置和server更新 ([6526a43](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6526a43dfc7268471685ef4ea66174311026b866))
* shipping自动化server增强 ([b02698f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b02698fc8a014f02ba79893537a243d28056857b))
* store automation assets in MinIO ([66d9386](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66d938647cb46501ee68954c028e0046928c366b))
* support Jane BOM summary compare ([86bf467](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86bf4677d6bf16b62e3da7cd7dc1d58f866e5ec8))
* update automation workflows and dashboard ([4cfcb70](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cfcb70011f84c04df4746dca23bc2cb06e433ed))
* update automation workflows and versioned installers ([4267f6e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4267f6e4d84cd323933277d806533a3e4991a53f))
* update invoice reorder module, web automation, and shipping automation ([73cac3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73cac3c4423c15b323f5139c2b510bc685577dab))
* update wandai shipping templates and labels ([8ab2fdd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8ab2fdd1b2af72be9e3306ef72c8ee6742d08e09))
* 优化 Jane BOM 汇总排序高亮 ([a533404](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a533404c0ea2fc7992c89ab70c423a1c367bae34))
* 优化前端模块显示 ([09bd61a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09bd61a397b0488987de61d99620450b77c77edb))
* 场景执行页全面重构 — 毛玻璃Hero、渐变图标、teal主题色、优雅动画 ([1bea0e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bea0e65f3d300e9091a3cfc36d25889b3d2165d))
* 增加Jessca对账诊断 ([f0682ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f0682ed89b61a3632da3c981b3f668e0b68e3a6b))
* 增强 ticket 归属请求诊断 ([c604055](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c60405532f478c4ea88cbe7c75f762dc50793add))
* 完善自动化存储与小助手离线安装 ([97060bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97060bdb58efbb4b4eb088a63ee89e1f0895df8e))
* 完善自动化断点续跑与执行档案 ([54de2d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54de2d24f7db5c72526e8a710ef2506ff35e6b47))
* 导航栏名称加上Sophia标识 + shipping自动化跟进 ([ee098af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee098af115d2c74c2ad6793ad6dadc0f83625e24))
* 扩展 Jessca TC INV 费用核对 ([39510c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/39510c70b321f081cedad166c5ba602a05a91b67))
* 扩展Jessica对账Packing List核对 ([713aeb3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/713aeb34462eb59d176352b47c8351515fb7d64d))
* 接入 Koi 后台壳并完善自动化模块 ([6e2b796](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6e2b796ad12aaff7a2247d920da11336185edc8b))
* 接入 TOS 桌面安装包下载 ([b287039](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b28703987c08346c4f78ec8848dcd8e9ed721ccb))
* 接入网页自动化主入口 ([54a1fa7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54a1fa76e86f0bbeff67e1d0879d0de2bce190da))
* 支持 Jessca TC INV PDF 核对 ([4caf778](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4caf77843e75f49253fbd5bf45b5fdf990f2a02f))
* 支持产地证PDF OCR核对 ([75c7da0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/75c7da0fe11d9f2a47f1f1228b41609f039f4e3d))
* 支持产地证批量多Sheet核对 ([6f30913](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f309132aeb7116123c16519c65793b9fc03ca14))
* 支持自动化模块热更新 ([1fdccd7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fdccd7ec7e455d9e89b0fc90901767e0600cc73))
* 收口系统接口后端契约 ([bf449da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bf449da903d362a7c66457eaf4cad2e4cfa7e980))
* 新增 TOS 完整安装包链路 ([5d63b1e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5d63b1ebb21dd1565db0e6de4c8dc0b787a6e8a5))
* 更新 Jane PRODUCTION 核对 ([5ab6a75](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ab6a75ef0efc7848b2561034f467cd777114a71))
* 更新Sophia Tina报表生成 ([d094f6f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d094f6fff12e559101c3209b1f341dc7f027d964))
* 添加 Draft 与 Packing List 核对模块 ([1054c0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1054c0e83563d67ff9b3e88f4d26f45c53a7cd3a))
* 添加 Draft 箱数英文列 ([1f9c832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1f9c832073cce43ed22104b1bca92f2fff83303e))
* 添加 Excel 个人历史结果页 ([e0df1de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e0df1dec44bd1fbf20e76924d2d932422e51ea50))
* 添加 Excel 历史结果下载 ([09db332](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09db332eb790d7e4e20df9cbd310ed7eae205542))
* 添加 Web 端版本公告弹窗链路 ([9bde9f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9bde9f9439d049ac32c37cad0656a0e986c89ee5))
* 添加Excel上传备份 ([2fde0fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2fde0fa00e2d3ee18cb3aeca4321f313722acec0))
* 添加iPlex核对与批次更新提示 ([ca0262e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca0262e92baab88ad8dd2172ea48e1de02bc5bf8))
* 添加PO自动下载账号筛选 ([94520f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94520f7b19e2a0e5b1d0f5ab7e48989dd9539959))
* 添加TMS财务表格数据处理模块 ([66ad377](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ad37720a5d02020d0a4c359338ee4c6b73f8e9))
* 添加本地自动化凭据保存 ([4bb35de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb35dece64ac8450694086552e428a51692eb37))
* 添加混合后端开发模式 ([3678d2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3678d2c1a407383d0024e89241de66c6c1862849))
* 添加版本发布档案记录链路 ([8b72c74](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b72c74d1947143fe3a046d48c44d9857403c57e))
* 添加版本更新提示弹窗 ([0bfe791](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0bfe7912f9993ac5514199a598f8cb73b005cf00))
* 添加自动化版本发布链路 ([aa2f7f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/aa2f7f711490dce941627c9d55b4be19999fcb21))
* 添加通用 Excel 模板映射测试模块 ([03139fb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/03139fb392fb190cfafdbb06c9430e832802756b))
* 源码化IT发票PDF重排页面 ([7d55d16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d55d1678f250fcc322d75fa17fe4be80fadad75))
* 系统设置语言切换下拉框美化 — 自定义dropdown、圆角、动画 ([6425875](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6425875091f804d41ff4c9eba7cba56e481fa94b))
* 系统设置页面全面美化 — 毛玻璃Hero、渐变图标卡片、优雅配色 ([50eae61](http://172.16.48.208:3001/luenthai-ai/TOS/commit/50eae61e90abb1a648459b81e1e46f426f81b091))
* 统一 Jason 模块前后端入口 ([53d86f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/53d86f76800b84c2c8af46971b09dfc98d74f5c5))
* 统一Excel处理页样式 ([492c0bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/492c0bbeb0fbccfe713dc696d0a668c3c6db5112))
* 自动化模块静默预更新与箱单下载优化 ([5687ead](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5687eadb465550633244b726fc3b0cd7eb153f70))
* 自动化试验区更名为浏览器自动化，图标改为globe ([678863c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/678863c4bd91f5c76e74caa76a761065700a2b38))
* 补齐自动化页面和设置页改版 ([b873dcc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b873dccb133049a7c0971b3a4bcda4f08ddbc367))
* 调整 Eric Infornexus 前端入口 ([8a871cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a871cb68f1093358c7612dd64b4c109dcd7203b))
* 调整 Eric Infornexus 前端入口 ([c30c2a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c30c2a3fe638bea1aa058f63248eafffd2959da1))
* 调整 Jessca TC INV 核对表 ([8c94ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8c94ffb14ef2e4d6783d4586e6ca1ec1b6c758f5))
* 调整业务模块导航归属 ([73f0373](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73f0373b0ec26dd680f4b29454cd2a6da38e5628))
* 调整数据核对与 Jane 自动化入口 ([0f4f43c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f4f43cfd60ec74229d6abbdccd60fc73eb114f1))
* 重建 Work Sales 数据写入 ([a413676](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a413676afc0a0a1251d33aca84ed1cbcc9cd343f))
* 重构内销对账表回填流程 ([1a2a128](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a2a128e0ebcee9f7ae7e8eeb18af7346bd843ef))
* 重构左侧导航为自适应三级结构（人名→分类→功能） ([15e7f34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15e7f34dd2db1bd948e1054ae5e7c05c36ef9543))
* 重构系统设置与版本更新入口 ([3fc2a23](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3fc2a23860eca21623d8fdf4a83b0b8527e34830))

### Bug Fixes

* align Eric YTIC reconciliation output ([b66e624](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b66e6249bac0ab7cade82a9bae475c5f539a9212))
* align release latest version and package excludes ([1fba7c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fba7c7a0f3c763854c60a32e54ccea403f55245))
* block unwired capture run mode ([c2c479d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c2c479dc1ed04c492ea53d5c17a27d80c23299e8))
* clarify automation run mode guards ([5e0b227](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5e0b227ee40a4846ade628ad57c34f962f51e3fd))
* complete English UI release ([9ec090a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ec090af1eac183911da391e7858fc155d3f307d))
* continue shipping flow after row errors ([ed7a0b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed7a0b00b1b793c283a369d53243efa9e599c472))
* defer shipping create-shipment stage ([bfb3327](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bfb332749596b20ed79f1c6b7c27ea6267dfcfe4))
* enforce Sophia price priority ([eb753c4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/eb753c45207659500c76389e81486b752c42aecd))
* force shipment scan mode selection ([1cdb826](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1cdb82615318d023d6f82554589faaa6ebe301bc))
* handle shipment scan dialog flow ([a80f2a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a80f2a7ecd7ab070719f0e73971e1243f9c52b55))
* harden network sanitizer checks ([73b06b9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73b06b9eacbb8cdba5785b62b198f9170981c551))
* harden shipping apply step ([ebf3d17](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ebf3d1728ff28ae3808c305a5e97faec3a4f275e))
* hero层级提升至z-index:10，下拉框不被版本卡片遮挡 ([8838024](http://172.16.48.208:3001/luenthai-ai/TOS/commit/88380245da41e700f0b0b90345df8960cd5bf85b))
* Jane-SAP和Eric-Infornexus卡片网格统一为3列 ([9013813](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90138133a58d50fa4c079454cb202b5fce0527a4))
* limit Eric reconciliation workbook sheets ([239e8a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/239e8a99d44283c1bd46a8bef15c6a291ef77bb7))
* pass shipment scan action to shipping workflow ([5693b13](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5693b13c01d1e7060242551f0b4e13fe6fcb10c5))
* prevent nested electron build artifacts ([89ecc0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/89ecc0be2d6f38708cf5ead512829c386421adba))
* rebuild backend runtime for TOS releases ([e8021eb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8021eb3c0675c768a07874e4f1999a4bec8aba5))
* redact top-level array payloads ([37deb89](http://172.16.48.208:3001/luenthai-ai/TOS/commit/37deb89dd2cb74d214827bcac3990ccfa577d7e4))
* rename invoice download nav label ([b01ad9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b01ad9c938757e410c72c8f7e217eaf45c010973))
* rename PO download UI to invoice ([598c80d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/598c80d12864f00c5be6890b34b6ca424ce037ca))
* scope shipment action override to Xinlongtai ([e3e7dfa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3e7dfabb261e92b9386eea859d644981a76dd4e))
* selectLang类型修正为AppLanguage，修复TS2322 ([595b6bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/595b6bb2b592538949409ef3a650fd0068db4ac3))
* send Xinlongtai automation id to executor ([844f6ea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/844f6ea5ece625bced602e24cf178fc00d8fc203))
* speed up web automation ui flow ([becc371](http://172.16.48.208:3001/luenthai-ai/TOS/commit/becc371d018f4b1125e1ef1c9b8c26cc10586646))
* stabilize automation excel drag drop ([663266c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/663266c767a4a565bd44cbad26b09d9dad15829a))
* stabilize automation helper installer download ([15db020](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15db0206967078c14e9365148bbeea49744f1749))
* stabilize shipping automation and electron file drops ([3a569f3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a569f35a9df712eb029bddac98f889651034f8b))
* stabilize shipping2 bulk row updates ([737cb69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/737cb69e00bb9959ea308ed34457bc6e6c597ea4))
* submit shipping login immediately ([8f04958](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f049584eea398dab325833c95b2fb56ac020b4d))
* support assign equipment action for Xinlongtai shipping ([12fd07b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12fd07b9fc9a299ad5d3aa3b6ac0b0fb919d6a59))
* sync automation helper runtime version ([f82f7c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f82f7c32405014f70773ef1f91275eb13f0e58f5))
* sync installer manifest and release scripts ([c5c71f0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5c71f02825cce72d6559a9f7aa074d7f7eceba8))
* verify shipment scan radio selection ([b38d1ae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b38d1ae5e7ef19f7fd1cc3fab3cd657ffc7bef5e))
* version installer names and remote release logs ([08905e0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/08905e0f2988b8f11b6bfbd58b3e199c7eecb92d))
* 中文化 TOS 桌面安装向导 ([154793b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/154793b0ea1fdb84fa1f8e41059eaf65cbbb6ee5))
* 仿照小助手修复 TOS 安装目录被清空 ([9d60bb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d60bb6b0d3ee2256ff60011a2c5cf72d3bc08f1))
* 优化 Eric 国家行底色 ([ca25943](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca25943b4873f483a99ab1ea083000609fe769f3))
* 优化 Jane 成品表生成规则 ([51f499a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/51f499a52ce1b3353a0457e2cd0463f289269983))
* 优化 SAP BTP ticket 归属采集 ([cba32f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cba32f9a3065a670046f61c992a94b06a83d35b2))
* 优化 ticket 统计并发和总数提示 ([cb421f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cb421f1a70af42553c56a51861a763f2a84bae7a))
* 优化 ticket 请求诊断与弹窗交互 ([1939964](http://172.16.48.208:3001/luenthai-ai/TOS/commit/193996421a5966b16415c30bb2b011baf5126673))
* 优化 TMS 财务追加处理 ([77d1a3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/77d1a3cfca062cd800e871ec2543c9696ba4c418))
* 优化处理记录和核对结果展示 ([4bd17fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bd17fa4cafa79461adc180ddecc1f95e411ff51))
* 优化浏览器自动化错误提示 ([c7f79d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c7f79d244fa3fd927281a308ee31de010b745aff))
* 优化版本更新记录自动排序 ([7e4a4df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7e4a4df502f6672fcb93556cb2d76183a8644b5a))
* 使用浏览器原生下载安装包 ([85f644c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/85f644c72bb7afee95fe7c0dc7603d9917c2e6e4))
* 使用系统 PowerShell 解压 TOS 安装包 ([ca5c64a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca5c64ae96313b67984e81b8d149088109184563))
* 使用系统 tar 解包 TOS 安装包 ([48b0357](http://172.16.48.208:3001/luenthai-ai/TOS/commit/48b0357f5ff2dcbaa1b980798b154853eaa66fc5))
* 保护小助手更新时的运行任务 ([1643574](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1643574e91452b0a01c4fa10ac88537ef5ecf0bb))
* 修复 adidas Materials 助手打包与版本同步 ([410819b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/410819bea13303a7d8c0c0e2d448ac7365811149))
* 修复 Draft Packing 描述和版本记录 ([69c5db9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/69c5db93683f17a1b62961f68baeb269d3addd98))
* 修复 Draft Packing 旧后端兼容判断 ([6ac7c34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ac7c34a3aef5e42e5f1d883e73a899f1c60aa9a))
* 修复 FTA 产地证字段提取 ([4bb175b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb175b131cea3bcb1b5e1a464c56d2b1c575f52))
* 修复 GitCode 工作流语法 ([72fa825](http://172.16.48.208:3001/luenthai-ai/TOS/commit/72fa825d2ffd2e0782d6c471b830de23c2a519a5))
* 修复 hybrid 默认入口和首页分流 ([0271bb5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0271bb5f56e75ea7c1e84d190413632fd89f6aba))
* 修复 Infor Nexus Invoice 下载登录 ([cd8595b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cd8595b4f602bf90f5e15785d889bb52acb69d1a))
* 修复 Infornexus 手动打开搜索页 ([fe7ea04](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fe7ea04460781fa438e5c279c045d8a9f49a2a97))
* 修复 Infornexus 自动添加搜索框等待 ([f227d6c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f227d6c01f09869d760e05cc09ba0427d50bf45f))
* 修复 Infornexus 自动添加搜索流程 ([d4e6f36](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d4e6f3649bd42eb9b25404ae2615ab996f6a56e6))
* 修复 Jane 数量表款号排序 ([8d2b016](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8d2b0164a84220e1a3d2c8446b2df8f2045c0d77))
* 修复 Jessica invoice 表头解析 ([7f131cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7f131cfc59093a0e942d598592ae1e7d9c41ef01))
* 修复 Jessica 单据核对解析与导航文案 ([9eb36ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9eb36ef18700b9364e9cd3e652f1dba5627380ff))
* 修复 Jessica 参考表诊断归因 ([a0499b7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a0499b73db1718717ca6f2f0a7daba36ae5b1592))
* 修复 Jessica 多箱单 PDF 核对 ([8072bde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8072bdea01e22b47d4cde6d12cba503814e94caa))
* 修复 Shipping 自动化账号与安装包发布流程 ([b3b5ffc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b3b5ffc2b01becd72bc383bb2a1b89c49a4ffb4e))
* 修复 Sophia/Tina 0617 报表字段契约 ([26f74f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/26f74f1fd1814f899dae2a105e19fffd771930ff))
* 修复 TMS 财务上传和 Work Sales 处理 ([66ceef5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ceef52a94a752f268e27d1123b43bf87614b9e))
* 修复 TOS 安装目录为空 ([83625e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83625e6c2555e09e703193aac41162c5dbbad8be))
* 修复iPlex日期序列显示 ([b29356c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b29356c7b2318a998f1380b4bac59092d6d4d0b1))
* 修复Jane排序和网页后端地址 ([bbb79a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bbb79a3e911ea0656929070bb57dfb07314abac6))
* 修复languageOptions.find报错 — computed需.value访问 ([af3c8ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af3c8ed77eea59bca2117477ce19f2b1d6f2e2a6))
* 修复Sophia Tina导出Excel兼容性 ([86af2cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86af2cfd70431dada08463349165cac2b518dfd3))
* 修复历史结果和下载数据分流 ([7a6c0f8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a6c0f85a9cdc56baa02f326b4d5cbd5395db65a))
* 修复历史结果页下载按钮 ([74e1fca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/74e1fcabb070ec5af77c02f5298f3218bec192b6))
* 修复小助手版本同步 ([d7fcb80](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d7fcb80fc511471cadc5abf0ca264a4c358968f7))
* 修复服务器历史结果归档 ([ef620a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ef620a1c8d8f42803d315fde1bcf6fed06e4466e))
* 修复本地开发入口误用 npm shim ([5551a91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5551a91e560dd273bcb4f9ea1974eac270979416))
* 修复本地自动化执行档案数据源 ([f30b86c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f30b86cdd9a6ef43e98b83d1429558434ba1dc97))
* 修复桌面安装器完整性误判 ([1881021](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1881021d0d7480f456f7273650f9375af7dbbd53))
* 修复版本更新记录排序 ([e909358](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e909358811fc3cb808a30e952486c81ca13e6590))
* 修复版本记录总数与本地后端链路 ([47410c0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/47410c0eb81a2acbf218caf2e166ce5b844d0e0b))
* 修复箱单断点续跑线上接口地址 ([833637e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/833637e363ef13dcf0a2a1ea0a5b565f371bce51))
* 修复自动下载箱单执行器连接状态 ([5ed4781](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed4781c658a9dfa1ca8e64e5e22d68fa71b58b7))
* 修复自动化模块热更新旧进程复用 ([782f4fd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/782f4fd1382bd5e685b53841754714570c7f3e90))
* 修复自动化模板下载错误提示 ([6449259](http://172.16.48.208:3001/luenthai-ai/TOS/commit/644925999b0ded4fd38e370c5fea6c5be497915a))
* 修复自动化账号保存体验 ([936e314](http://172.16.48.208:3001/luenthai-ai/TOS/commit/936e31417eb3f8270814a87622dacefe41a558f9))
* 修复首页 Excel 使用次数统计 ([a2ee53b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a2ee53b05a7ef1171d86fae2cb8e6d78c5681816))
* 兼容历史结果模块别名 ([04cf31a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/04cf31ab960bc15a83b91729159e2afa2379d2f7))
* 内销对账附加费列保持为空 ([8a89a14](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a89a147afc9122f6a747e8d0b13728d1173dbaf))
* 切换自动更新源到 GitHub ([6943783](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6943783e37281a0e32140a4c0874a62654be24ca))
* 同步 Jason PDF 更新记录路径 ([dfaccb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dfaccb63404112fcfc03c2e0c4dc0ea948c3c486))
* 同步当前版本记录兜底 ([135f6e5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/135f6e59b08b72375465cf22bad3668730202edf))
* 同步服务器版本号 ([7d8da22](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d8da22ac680e8f871d207b5e9234591cc00c5c0))
* 同步服务器部署后端数据目录 ([84c4790](http://172.16.48.208:3001/luenthai-ai/TOS/commit/84c4790f0cc68148e750a79ee2825d5576d50778))
* 同步服务器部署版本更新记录 ([988a692](http://172.16.48.208:3001/luenthai-ai/TOS/commit/988a6920aed8100cd460babf3105f4382f76ca44))
* 同步版本记录页面更新 ([28255a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/28255a7cb79e532019928ceaee823ef490499836))
* 场景页返回按钮改为router.back()，修复空白页问题 ([7109728](http://172.16.48.208:3001/luenthai-ai/TOS/commit/710972848040bb36f9ec57d6a0c31c0e617d2ab8))
* 完善后端 API 契约兼容校验 ([e161542](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e161542197c9fa6bd1a39fd29b5fb5893519b255))
* 完善服务器版设置与英文文案 ([19ac90e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/19ac90e44ba883010c12002cdc57b95e1a74c9de))
* 归档 ticket 统计结果文件 ([1c2cec7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c2cec7d8747cac87b8d51b141aa5c4d4a851348))
* 执行箱单下载前刷新执行器状态 ([535f74a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/535f74a4629c49c43cf445a0e07dbcee07e6cce9))
* 支持上传自动化结果内容归档 ([92d2d59](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92d2d59917ad4463e7bf8643a2aa71bea09d56cf))
* 收口桌面外链打开边界 ([9381fde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9381fdeeadd349dfd665bd6c8716055f6ccedb03))
* 收窄 Eric 核对范围 ([92dafa5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92dafa5f396bbcc67a4adb99abbd6389edd818ea))
* 收紧本地后端和安全边界 ([33a8dcf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/33a8dcf7380a1c6c68f62751e87df3c48effa899))
* 显示 Excel 历史结果下载按钮 ([319d684](http://172.16.48.208:3001/luenthai-ai/TOS/commit/319d68486fb8e756a495d3098b6d1572811e824a))
* 服务端归档 ticket 统计 Excel ([fed8505](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fed85051416437f4dbf575c86659c8eff198c0d1))
* 桌面版连接服务器后端 ([3e99f85](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3e99f85f6a4274306c9d7acd01f2c97dd8e2efba))
* 浏览器环境下导出诊断包按钮增加提示 ([acf8d38](http://172.16.48.208:3001/luenthai-ai/TOS/commit/acf8d3815db17608a95dad732069f985aa2d90f4))
* 浏览器环境导出诊断包改为Toast提示，优化交互体验 ([2c07dba](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2c07dbad46af6316b71f82e6aee8af16544261ad))
* 版本更新记录直连服务器兜底 ([7fe486e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fe486ee550d124d70c9e7c3ef066b8d9c322f1c))
* 移除 GitCode 工作流插件依赖 ([194f02f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/194f02f4df382f55a9cd8b81a52146f14c7406ef))
* 移除overflow:hidden，确保功能按钮完整显示 ([1930c7f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1930c7f46524fe832cb29d02276f10efaedae76e))
* 等待服务器部署服务就绪 ([e774a69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e774a69b31ff6924f207bc102b1c09957f5687b1))
* 等待服务器部署服务就绪 ([591dc6a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/591dc6acb89f5118977d90da7442fcb538f0a91d))
* 精简 Jane SAP 自动化入口 ([2954ec3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2954ec334e2ce157ea0c63b0bb403592c3681a1d))
* 补齐小助手版本发布资产 ([67f84b1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/67f84b1be0ef24dc2956781e928f278f57e9e85f))
* 解耦自动化助手版本 ([a334124](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a334124d71abdaeac71b7ca0a2fad06ace203dbe))
* 设置页显示后端运行版本 ([e8ff08b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8ff08bc9c42dd5d09a2be16b3ba211939dc9537))
* 识别Jessca发票DOC费用 ([a7e61ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e61ef7bc666dbd58bde5a81eb17fe44fc85dd9))
* 语言下拉框置顶、宽度对齐触发器 ([d3c327d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d3c327d8504a47c8c0b23aaa7ff7b52a75dd96cf))
* 调整 Draft Packing 菜单归属 ([92bcb2d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92bcb2de46a6c09d3b612891f5a78554c603d5ab))
* 调整 Eric 核对结果文案 ([869775d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/869775db8dc83ec439c07e10e2d7d9f1247841e8))
* 调整 Gitea 部署脚本检查范围 ([c6cf1d6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6cf1d6ba91f7164367db1047c7c06de96e9b13d))
* 调整 Jane 成品表排序 ([57fbf68](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57fbf683e0e8cda19cb8efdd1468dfc610c04539))
* 调整 Jessca TC INV 核对结果展示 ([1d803ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1d803eff1b5d4c46c999c581cba6db77ce9233a2))
* 调整 Lucia 财务页面文案 ([40e2f0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/40e2f0ebac88ba3647beb1c6f1749a63bb2433f6))
* 调整 TC INV 核对矩阵布局 ([b58c40e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b58c40e83adc43d50f57e501efe93353c0400b31))
* 调整Sophia Tina报表生成逻辑 ([6998d15](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6998d1579505896043e3b94ef8ad02e6d868bfce))
* 调整前端模块文案 ([731d77b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/731d77be526ddf8cd8a89b0d88fb914ff5ebe2a5))
* 运行模式非打包环境下显示'浏览器'替代'开发/预览' ([42d73a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42d73a758eda99f3b7876f6fd4da29c2278dd9a1))
* 返回安装包下载文件大小 ([857e7ff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/857e7ffbf122f8a37bdb0099463cbc1b22174c02))
* 返回自动化归档文件下载地址 ([63d9bf3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/63d9bf37b13431a0319290a428aef7e1091b9eb6))
* 避免版本记录缓存提交循环写入 ([b04b31d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b04b31d8534b8d99518dc963a2ab2e2125f51cac))
* 隐藏浏览器环境更新状态徽标 ([11d5850](http://172.16.48.208:3001/luenthai-ai/TOS/commit/11d5850c82615b2bfd7de3a9d17ee6340652fad8))

## 1.0.0-beta.3.1 (2026-07-02)

### Features

* add helper and installer update panels ([95ddc7c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/95ddc7cbb692bb040f6c44410d53f26f49f11b97))
* add installer fallback download release flow ([e4f700a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e4f700ab87ff2cc8ad2856f38983c8f4d2a1f393))
* add Jane BOM and outbound compare ([1343d9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1343d9c26d16d0c92c8f5e117faedcb8ea13a290))
* add Jane BOM summary module ([7df82b6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7df82b61f9adecd7098a7407485bd962aba2211f))
* add legacy router for it_invoice_pdf_reorder and backend port discovery ([1ae6863](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1ae686371d7991cec11c7064663ce2cbe20a5e26))
* add PO auto download workflow ([18799c1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/18799c1e2e2a6070781b00f124ce7945f98a6539))
* add shipping 2 bulk automation flows ([6f75b5a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f75b5a20916f4eb9d697ef26cd289ffaa54e367))
* add shipping PO Excel automation ([f550eeb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f550eebc91cf8a86a9f66024bb42297668850462))
* adidas材料收集器页面全面重构 — 毛玻璃Hero、shimmer卡片、脉冲时间线、操作提示区 ([0a313cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0a313cfa1cbbf5208bc2e777c2b56668f820c252))
* analyze captured automation requests ([733f21c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/733f21c4e909341eee62041e2f67ce20c298a13d))
* apply shipping equipment changes per PO ([f2ab811](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f2ab8116f1c7de3beae8eafb61ddad0b6645d90c))
* beautify sidebar navigation with per-module icons and left accent bar ([8b83004](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b83004685afd60a32605be4b2ac7fb1da9f6c7b))
* confirm shipping PO entries ([0f1f3df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f1f3df3e285635d0c44f61b3fcafb3b6cd4ef59))
* extend shipping create shipment flow ([af47aec](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af47aec209ab1f4d22d32dcad3e63e10af576131))
* guard unsupported automation run modes ([a4786fc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a4786fcc3135c0992cd32334941f9b6e4721298f))
* Jane-SAP/Eric列表页全面美化 — 毛玻璃Hero、shimmer色条、渐变图标、优雅卡片 ([3288ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3288ffbe1074d4052511c7ff7ea354a02daab823))
* refine Jane navigation and settings release UI ([3162602](http://172.16.48.208:3001/luenthai-ai/TOS/commit/316260218e67978ee74df3d655e0ea2e31a35e1a))
* shipping执行器配置和server更新 ([6526a43](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6526a43dfc7268471685ef4ea66174311026b866))
* shipping自动化server增强 ([b02698f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b02698fc8a014f02ba79893537a243d28056857b))
* store automation assets in MinIO ([66d9386](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66d938647cb46501ee68954c028e0046928c366b))
* support Jane BOM summary compare ([86bf467](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86bf4677d6bf16b62e3da7cd7dc1d58f866e5ec8))
* update automation workflows and dashboard ([4cfcb70](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4cfcb70011f84c04df4746dca23bc2cb06e433ed))
* update automation workflows and versioned installers ([4267f6e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4267f6e4d84cd323933277d806533a3e4991a53f))
* update invoice reorder module, web automation, and shipping automation ([73cac3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73cac3c4423c15b323f5139c2b510bc685577dab))
* update wandai shipping templates and labels ([8ab2fdd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8ab2fdd1b2af72be9e3306ef72c8ee6742d08e09))
* 优化 Jane BOM 汇总排序高亮 ([a533404](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a533404c0ea2fc7992c89ab70c423a1c367bae34))
* 优化前端模块显示 ([09bd61a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09bd61a397b0488987de61d99620450b77c77edb))
* 场景执行页全面重构 — 毛玻璃Hero、渐变图标、teal主题色、优雅动画 ([1bea0e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1bea0e65f3d300e9091a3cfc36d25889b3d2165d))
* 增加Jessca对账诊断 ([f0682ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f0682ed89b61a3632da3c981b3f668e0b68e3a6b))
* 增强 ticket 归属请求诊断 ([c604055](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c60405532f478c4ea88cbe7c75f762dc50793add))
* 完善自动化存储与小助手离线安装 ([97060bd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/97060bdb58efbb4b4eb088a63ee89e1f0895df8e))
* 完善自动化断点续跑与执行档案 ([54de2d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54de2d24f7db5c72526e8a710ef2506ff35e6b47))
* 导航栏名称加上Sophia标识 + shipping自动化跟进 ([ee098af](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ee098af115d2c74c2ad6793ad6dadc0f83625e24))
* 扩展 Jessca TC INV 费用核对 ([39510c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/39510c70b321f081cedad166c5ba602a05a91b67))
* 扩展Jessica对账Packing List核对 ([713aeb3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/713aeb34462eb59d176352b47c8351515fb7d64d))
* 接入 Koi 后台壳并完善自动化模块 ([6e2b796](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6e2b796ad12aaff7a2247d920da11336185edc8b))
* 接入 TOS 桌面安装包下载 ([b287039](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b28703987c08346c4f78ec8848dcd8e9ed721ccb))
* 接入网页自动化主入口 ([54a1fa7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/54a1fa76e86f0bbeff67e1d0879d0de2bce190da))
* 支持 Jessca TC INV PDF 核对 ([4caf778](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4caf77843e75f49253fbd5bf45b5fdf990f2a02f))
* 支持产地证PDF OCR核对 ([75c7da0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/75c7da0fe11d9f2a47f1f1228b41609f039f4e3d))
* 支持产地证批量多Sheet核对 ([6f30913](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6f309132aeb7116123c16519c65793b9fc03ca14))
* 支持自动化模块热更新 ([1fdccd7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fdccd7ec7e455d9e89b0fc90901767e0600cc73))
* 收口系统接口后端契约 ([bf449da](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bf449da903d362a7c66457eaf4cad2e4cfa7e980))
* 新增 TOS 完整安装包链路 ([5d63b1e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5d63b1ebb21dd1565db0e6de4c8dc0b787a6e8a5))
* 更新 Jane PRODUCTION 核对 ([5ab6a75](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ab6a75ef0efc7848b2561034f467cd777114a71))
* 更新Sophia Tina报表生成 ([d094f6f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d094f6fff12e559101c3209b1f341dc7f027d964))
* 添加 Draft 与 Packing List 核对模块 ([1054c0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1054c0e83563d67ff9b3e88f4d26f45c53a7cd3a))
* 添加 Draft 箱数英文列 ([1f9c832](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1f9c832073cce43ed22104b1bca92f2fff83303e))
* 添加 Excel 个人历史结果页 ([e0df1de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e0df1dec44bd1fbf20e76924d2d932422e51ea50))
* 添加 Excel 历史结果下载 ([09db332](http://172.16.48.208:3001/luenthai-ai/TOS/commit/09db332eb790d7e4e20df9cbd310ed7eae205542))
* 添加 Web 端版本公告弹窗链路 ([9bde9f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9bde9f9439d049ac32c37cad0656a0e986c89ee5))
* 添加Excel上传备份 ([2fde0fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2fde0fa00e2d3ee18cb3aeca4321f313722acec0))
* 添加iPlex核对与批次更新提示 ([ca0262e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca0262e92baab88ad8dd2172ea48e1de02bc5bf8))
* 添加PO自动下载账号筛选 ([94520f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/94520f7b19e2a0e5b1d0f5ab7e48989dd9539959))
* 添加TMS财务表格数据处理模块 ([66ad377](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ad37720a5d02020d0a4c359338ee4c6b73f8e9))
* 添加本地自动化凭据保存 ([4bb35de](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb35dece64ac8450694086552e428a51692eb37))
* 添加混合后端开发模式 ([3678d2c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3678d2c1a407383d0024e89241de66c6c1862849))
* 添加版本发布档案记录链路 ([8b72c74](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8b72c74d1947143fe3a046d48c44d9857403c57e))
* 添加版本更新提示弹窗 ([0bfe791](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0bfe7912f9993ac5514199a598f8cb73b005cf00))
* 添加自动化版本发布链路 ([aa2f7f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/aa2f7f711490dce941627c9d55b4be19999fcb21))
* 添加通用 Excel 模板映射测试模块 ([03139fb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/03139fb392fb190cfafdbb06c9430e832802756b))
* 源码化IT发票PDF重排页面 ([7d55d16](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d55d1678f250fcc322d75fa17fe4be80fadad75))
* 系统设置语言切换下拉框美化 — 自定义dropdown、圆角、动画 ([6425875](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6425875091f804d41ff4c9eba7cba56e481fa94b))
* 系统设置页面全面美化 — 毛玻璃Hero、渐变图标卡片、优雅配色 ([50eae61](http://172.16.48.208:3001/luenthai-ai/TOS/commit/50eae61e90abb1a648459b81e1e46f426f81b091))
* 统一 Jason 模块前后端入口 ([53d86f7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/53d86f76800b84c2c8af46971b09dfc98d74f5c5))
* 统一Excel处理页样式 ([492c0bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/492c0bbeb0fbccfe713dc696d0a668c3c6db5112))
* 自动化模块静默预更新与箱单下载优化 ([5687ead](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5687eadb465550633244b726fc3b0cd7eb153f70))
* 自动化试验区更名为浏览器自动化，图标改为globe ([678863c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/678863c4bd91f5c76e74caa76a761065700a2b38))
* 补齐自动化页面和设置页改版 ([b873dcc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b873dccb133049a7c0971b3a4bcda4f08ddbc367))
* 调整 Eric Infornexus 前端入口 ([8a871cb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a871cb68f1093358c7612dd64b4c109dcd7203b))
* 调整 Eric Infornexus 前端入口 ([c30c2a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c30c2a3fe638bea1aa058f63248eafffd2959da1))
* 调整 Jessca TC INV 核对表 ([8c94ffb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8c94ffb14ef2e4d6783d4586e6ca1ec1b6c758f5))
* 调整业务模块导航归属 ([73f0373](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73f0373b0ec26dd680f4b29454cd2a6da38e5628))
* 调整数据核对与 Jane 自动化入口 ([0f4f43c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0f4f43cfd60ec74229d6abbdccd60fc73eb114f1))
* 重建 Work Sales 数据写入 ([a413676](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a413676afc0a0a1251d33aca84ed1cbcc9cd343f))
* 重构内销对账表回填流程 ([1a2a128](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1a2a128e0ebcee9f7ae7e8eeb18af7346bd843ef))
* 重构左侧导航为自适应三级结构（人名→分类→功能） ([15e7f34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15e7f34dd2db1bd948e1054ae5e7c05c36ef9543))
* 重构系统设置与版本更新入口 ([3fc2a23](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3fc2a23860eca21623d8fdf4a83b0b8527e34830))

### Bug Fixes

* align Eric YTIC reconciliation output ([b66e624](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b66e6249bac0ab7cade82a9bae475c5f539a9212))
* align release latest version and package excludes ([1fba7c7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1fba7c7a0f3c763854c60a32e54ccea403f55245))
* block unwired capture run mode ([c2c479d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c2c479dc1ed04c492ea53d5c17a27d80c23299e8))
* clarify automation run mode guards ([5e0b227](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5e0b227ee40a4846ade628ad57c34f962f51e3fd))
* complete English UI release ([9ec090a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9ec090af1eac183911da391e7858fc155d3f307d))
* continue shipping flow after row errors ([ed7a0b0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ed7a0b00b1b793c283a369d53243efa9e599c472))
* defer shipping create-shipment stage ([bfb3327](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bfb332749596b20ed79f1c6b7c27ea6267dfcfe4))
* enforce Sophia price priority ([eb753c4](http://172.16.48.208:3001/luenthai-ai/TOS/commit/eb753c45207659500c76389e81486b752c42aecd))
* force shipment scan mode selection ([1cdb826](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1cdb82615318d023d6f82554589faaa6ebe301bc))
* handle shipment scan dialog flow ([a80f2a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a80f2a7ecd7ab070719f0e73971e1243f9c52b55))
* harden network sanitizer checks ([73b06b9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/73b06b9eacbb8cdba5785b62b198f9170981c551))
* harden shipping apply step ([ebf3d17](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ebf3d1728ff28ae3808c305a5e97faec3a4f275e))
* hero层级提升至z-index:10，下拉框不被版本卡片遮挡 ([8838024](http://172.16.48.208:3001/luenthai-ai/TOS/commit/88380245da41e700f0b0b90345df8960cd5bf85b))
* Jane-SAP和Eric-Infornexus卡片网格统一为3列 ([9013813](http://172.16.48.208:3001/luenthai-ai/TOS/commit/90138133a58d50fa4c079454cb202b5fce0527a4))
* limit Eric reconciliation workbook sheets ([239e8a9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/239e8a99d44283c1bd46a8bef15c6a291ef77bb7))
* pass shipment scan action to shipping workflow ([5693b13](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5693b13c01d1e7060242551f0b4e13fe6fcb10c5))
* prevent nested electron build artifacts ([89ecc0b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/89ecc0be2d6f38708cf5ead512829c386421adba))
* rebuild backend runtime for TOS releases ([e8021eb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8021eb3c0675c768a07874e4f1999a4bec8aba5))
* redact top-level array payloads ([37deb89](http://172.16.48.208:3001/luenthai-ai/TOS/commit/37deb89dd2cb74d214827bcac3990ccfa577d7e4))
* rename invoice download nav label ([b01ad9c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b01ad9c938757e410c72c8f7e217eaf45c010973))
* rename PO download UI to invoice ([598c80d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/598c80d12864f00c5be6890b34b6ca424ce037ca))
* scope shipment action override to Xinlongtai ([e3e7dfa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e3e7dfabb261e92b9386eea859d644981a76dd4e))
* selectLang类型修正为AppLanguage，修复TS2322 ([595b6bb](http://172.16.48.208:3001/luenthai-ai/TOS/commit/595b6bb2b592538949409ef3a650fd0068db4ac3))
* send Xinlongtai automation id to executor ([844f6ea](http://172.16.48.208:3001/luenthai-ai/TOS/commit/844f6ea5ece625bced602e24cf178fc00d8fc203))
* speed up web automation ui flow ([becc371](http://172.16.48.208:3001/luenthai-ai/TOS/commit/becc371d018f4b1125e1ef1c9b8c26cc10586646))
* stabilize automation excel drag drop ([663266c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/663266c767a4a565bd44cbad26b09d9dad15829a))
* stabilize automation helper installer download ([15db020](http://172.16.48.208:3001/luenthai-ai/TOS/commit/15db0206967078c14e9365148bbeea49744f1749))
* stabilize shipping automation and electron file drops ([3a569f3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3a569f35a9df712eb029bddac98f889651034f8b))
* stabilize shipping2 bulk row updates ([737cb69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/737cb69e00bb9959ea308ed34457bc6e6c597ea4))
* submit shipping login immediately ([8f04958](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8f049584eea398dab325833c95b2fb56ac020b4d))
* support assign equipment action for Xinlongtai shipping ([12fd07b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/12fd07b9fc9a299ad5d3aa3b6ac0b0fb919d6a59))
* sync automation helper runtime version ([f82f7c3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f82f7c32405014f70773ef1f91275eb13f0e58f5))
* sync installer manifest and release scripts ([c5c71f0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c5c71f02825cce72d6559a9f7aa074d7f7eceba8))
* verify shipment scan radio selection ([b38d1ae](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b38d1ae5e7ef19f7fd1cc3fab3cd657ffc7bef5e))
* version installer names and remote release logs ([08905e0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/08905e0f2988b8f11b6bfbd58b3e199c7eecb92d))
* 中文化 TOS 桌面安装向导 ([154793b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/154793b0ea1fdb84fa1f8e41059eaf65cbbb6ee5))
* 仿照小助手修复 TOS 安装目录被清空 ([9d60bb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9d60bb6b0d3ee2256ff60011a2c5cf72d3bc08f1))
* 优化 Eric 国家行底色 ([ca25943](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca25943b4873f483a99ab1ea083000609fe769f3))
* 优化 Jane 成品表生成规则 ([51f499a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/51f499a52ce1b3353a0457e2cd0463f289269983))
* 优化 SAP BTP ticket 归属采集 ([cba32f9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cba32f9a3065a670046f61c992a94b06a83d35b2))
* 优化 ticket 统计并发和总数提示 ([cb421f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cb421f1a70af42553c56a51861a763f2a84bae7a))
* 优化 ticket 请求诊断与弹窗交互 ([1939964](http://172.16.48.208:3001/luenthai-ai/TOS/commit/193996421a5966b16415c30bb2b011baf5126673))
* 优化 TMS 财务追加处理 ([77d1a3c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/77d1a3cfca062cd800e871ec2543c9696ba4c418))
* 优化处理记录和核对结果展示 ([4bd17fa](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bd17fa4cafa79461adc180ddecc1f95e411ff51))
* 优化浏览器自动化错误提示 ([c7f79d2](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c7f79d244fa3fd927281a308ee31de010b745aff))
* 优化版本更新记录自动排序 ([7e4a4df](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7e4a4df502f6672fcb93556cb2d76183a8644b5a))
* 使用浏览器原生下载安装包 ([85f644c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/85f644c72bb7afee95fe7c0dc7603d9917c2e6e4))
* 使用系统 PowerShell 解压 TOS 安装包 ([ca5c64a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ca5c64ae96313b67984e81b8d149088109184563))
* 使用系统 tar 解包 TOS 安装包 ([48b0357](http://172.16.48.208:3001/luenthai-ai/TOS/commit/48b0357f5ff2dcbaa1b980798b154853eaa66fc5))
* 保护小助手更新时的运行任务 ([1643574](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1643574e91452b0a01c4fa10ac88537ef5ecf0bb))
* 修复 adidas Materials 助手打包与版本同步 ([410819b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/410819bea13303a7d8c0c0e2d448ac7365811149))
* 修复 Draft Packing 描述和版本记录 ([69c5db9](http://172.16.48.208:3001/luenthai-ai/TOS/commit/69c5db93683f17a1b62961f68baeb269d3addd98))
* 修复 Draft Packing 旧后端兼容判断 ([6ac7c34](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6ac7c34a3aef5e42e5f1d883e73a899f1c60aa9a))
* 修复 FTA 产地证字段提取 ([4bb175b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/4bb175b131cea3bcb1b5e1a464c56d2b1c575f52))
* 修复 GitCode 工作流语法 ([72fa825](http://172.16.48.208:3001/luenthai-ai/TOS/commit/72fa825d2ffd2e0782d6c471b830de23c2a519a5))
* 修复 hybrid 默认入口和首页分流 ([0271bb5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/0271bb5f56e75ea7c1e84d190413632fd89f6aba))
* 修复 Infor Nexus Invoice 下载登录 ([cd8595b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/cd8595b4f602bf90f5e15785d889bb52acb69d1a))
* 修复 Infornexus 手动打开搜索页 ([fe7ea04](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fe7ea04460781fa438e5c279c045d8a9f49a2a97))
* 修复 Infornexus 自动添加搜索框等待 ([f227d6c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f227d6c01f09869d760e05cc09ba0427d50bf45f))
* 修复 Infornexus 自动添加搜索流程 ([d4e6f36](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d4e6f3649bd42eb9b25404ae2615ab996f6a56e6))
* 修复 Jane 数量表款号排序 ([8d2b016](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8d2b0164a84220e1a3d2c8446b2df8f2045c0d77))
* 修复 Jessica invoice 表头解析 ([7f131cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7f131cfc59093a0e942d598592ae1e7d9c41ef01))
* 修复 Jessica 单据核对解析与导航文案 ([9eb36ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9eb36ef18700b9364e9cd3e652f1dba5627380ff))
* 修复 Jessica 参考表诊断归因 ([a0499b7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a0499b73db1718717ca6f2f0a7daba36ae5b1592))
* 修复 Jessica 多箱单 PDF 核对 ([8072bde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8072bdea01e22b47d4cde6d12cba503814e94caa))
* 修复 Shipping 自动化账号与安装包发布流程 ([b3b5ffc](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b3b5ffc2b01becd72bc383bb2a1b89c49a4ffb4e))
* 修复 Sophia/Tina 0617 报表字段契约 ([26f74f1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/26f74f1fd1814f899dae2a105e19fffd771930ff))
* 修复 TMS 财务上传和 Work Sales 处理 ([66ceef5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/66ceef52a94a752f268e27d1123b43bf87614b9e))
* 修复 TOS 安装目录为空 ([83625e6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/83625e6c2555e09e703193aac41162c5dbbad8be))
* 修复iPlex日期序列显示 ([b29356c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b29356c7b2318a998f1380b4bac59092d6d4d0b1))
* 修复Jane排序和网页后端地址 ([bbb79a3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/bbb79a3e911ea0656929070bb57dfb07314abac6))
* 修复languageOptions.find报错 — computed需.value访问 ([af3c8ed](http://172.16.48.208:3001/luenthai-ai/TOS/commit/af3c8ed77eea59bca2117477ce19f2b1d6f2e2a6))
* 修复Sophia Tina导出Excel兼容性 ([86af2cf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/86af2cfd70431dada08463349165cac2b518dfd3))
* 修复历史结果和下载数据分流 ([7a6c0f8](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7a6c0f85a9cdc56baa02f326b4d5cbd5395db65a))
* 修复历史结果页下载按钮 ([74e1fca](http://172.16.48.208:3001/luenthai-ai/TOS/commit/74e1fcabb070ec5af77c02f5298f3218bec192b6))
* 修复小助手版本同步 ([d7fcb80](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d7fcb80fc511471cadc5abf0ca264a4c358968f7))
* 修复服务器历史结果归档 ([ef620a1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/ef620a1c8d8f42803d315fde1bcf6fed06e4466e))
* 修复本地开发入口误用 npm shim ([5551a91](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5551a91e560dd273bcb4f9ea1974eac270979416))
* 修复本地自动化执行档案数据源 ([f30b86c](http://172.16.48.208:3001/luenthai-ai/TOS/commit/f30b86cdd9a6ef43e98b83d1429558434ba1dc97))
* 修复桌面安装器完整性误判 ([1881021](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1881021d0d7480f456f7273650f9375af7dbbd53))
* 修复版本更新记录排序 ([e909358](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e909358811fc3cb808a30e952486c81ca13e6590))
* 修复版本记录总数与本地后端链路 ([47410c0](http://172.16.48.208:3001/luenthai-ai/TOS/commit/47410c0eb81a2acbf218caf2e166ce5b844d0e0b))
* 修复箱单断点续跑线上接口地址 ([833637e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/833637e363ef13dcf0a2a1ea0a5b565f371bce51))
* 修复自动下载箱单执行器连接状态 ([5ed4781](http://172.16.48.208:3001/luenthai-ai/TOS/commit/5ed4781c658a9dfa1ca8e64e5e22d68fa71b58b7))
* 修复自动化模块热更新旧进程复用 ([782f4fd](http://172.16.48.208:3001/luenthai-ai/TOS/commit/782f4fd1382bd5e685b53841754714570c7f3e90))
* 修复自动化模板下载错误提示 ([6449259](http://172.16.48.208:3001/luenthai-ai/TOS/commit/644925999b0ded4fd38e370c5fea6c5be497915a))
* 修复自动化账号保存体验 ([936e314](http://172.16.48.208:3001/luenthai-ai/TOS/commit/936e31417eb3f8270814a87622dacefe41a558f9))
* 修复首页 Excel 使用次数统计 ([a2ee53b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a2ee53b05a7ef1171d86fae2cb8e6d78c5681816))
* 内销对账附加费列保持为空 ([8a89a14](http://172.16.48.208:3001/luenthai-ai/TOS/commit/8a89a147afc9122f6a747e8d0b13728d1173dbaf))
* 切换自动更新源到 GitHub ([6943783](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6943783e37281a0e32140a4c0874a62654be24ca))
* 同步 Jason PDF 更新记录路径 ([dfaccb6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/dfaccb63404112fcfc03c2e0c4dc0ea948c3c486))
* 同步服务器版本号 ([7d8da22](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7d8da22ac680e8f871d207b5e9234591cc00c5c0))
* 同步服务器部署后端数据目录 ([84c4790](http://172.16.48.208:3001/luenthai-ai/TOS/commit/84c4790f0cc68148e750a79ee2825d5576d50778))
* 同步服务器部署版本更新记录 ([988a692](http://172.16.48.208:3001/luenthai-ai/TOS/commit/988a6920aed8100cd460babf3105f4382f76ca44))
* 同步版本记录页面更新 ([28255a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/28255a7cb79e532019928ceaee823ef490499836))
* 场景页返回按钮改为router.back()，修复空白页问题 ([7109728](http://172.16.48.208:3001/luenthai-ai/TOS/commit/710972848040bb36f9ec57d6a0c31c0e617d2ab8))
* 完善后端 API 契约兼容校验 ([e161542](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e161542197c9fa6bd1a39fd29b5fb5893519b255))
* 完善服务器版设置与英文文案 ([19ac90e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/19ac90e44ba883010c12002cdc57b95e1a74c9de))
* 归档 ticket 统计结果文件 ([1c2cec7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1c2cec7d8747cac87b8d51b141aa5c4d4a851348))
* 执行箱单下载前刷新执行器状态 ([535f74a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/535f74a4629c49c43cf445a0e07dbcee07e6cce9))
* 支持上传自动化结果内容归档 ([92d2d59](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92d2d59917ad4463e7bf8643a2aa71bea09d56cf))
* 收口桌面外链打开边界 ([9381fde](http://172.16.48.208:3001/luenthai-ai/TOS/commit/9381fdeeadd349dfd665bd6c8716055f6ccedb03))
* 收窄 Eric 核对范围 ([92dafa5](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92dafa5f396bbcc67a4adb99abbd6389edd818ea))
* 收紧本地后端和安全边界 ([33a8dcf](http://172.16.48.208:3001/luenthai-ai/TOS/commit/33a8dcf7380a1c6c68f62751e87df3c48effa899))
* 显示 Excel 历史结果下载按钮 ([319d684](http://172.16.48.208:3001/luenthai-ai/TOS/commit/319d68486fb8e756a495d3098b6d1572811e824a))
* 服务端归档 ticket 统计 Excel ([fed8505](http://172.16.48.208:3001/luenthai-ai/TOS/commit/fed85051416437f4dbf575c86659c8eff198c0d1))
* 桌面版连接服务器后端 ([3e99f85](http://172.16.48.208:3001/luenthai-ai/TOS/commit/3e99f85f6a4274306c9d7acd01f2c97dd8e2efba))
* 浏览器环境下导出诊断包按钮增加提示 ([acf8d38](http://172.16.48.208:3001/luenthai-ai/TOS/commit/acf8d3815db17608a95dad732069f985aa2d90f4))
* 浏览器环境导出诊断包改为Toast提示，优化交互体验 ([2c07dba](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2c07dbad46af6316b71f82e6aee8af16544261ad))
* 版本更新记录直连服务器兜底 ([7fe486e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/7fe486ee550d124d70c9e7c3ef066b8d9c322f1c))
* 移除 GitCode 工作流插件依赖 ([194f02f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/194f02f4df382f55a9cd8b81a52146f14c7406ef))
* 移除overflow:hidden，确保功能按钮完整显示 ([1930c7f](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1930c7f46524fe832cb29d02276f10efaedae76e))
* 等待服务器部署服务就绪 ([e774a69](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e774a69b31ff6924f207bc102b1c09957f5687b1))
* 等待服务器部署服务就绪 ([591dc6a](http://172.16.48.208:3001/luenthai-ai/TOS/commit/591dc6acb89f5118977d90da7442fcb538f0a91d))
* 精简 Jane SAP 自动化入口 ([2954ec3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/2954ec334e2ce157ea0c63b0bb403592c3681a1d))
* 补齐小助手版本发布资产 ([67f84b1](http://172.16.48.208:3001/luenthai-ai/TOS/commit/67f84b1be0ef24dc2956781e928f278f57e9e85f))
* 解耦自动化助手版本 ([a334124](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a334124d71abdaeac71b7ca0a2fad06ace203dbe))
* 设置页显示后端运行版本 ([e8ff08b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/e8ff08bc9c42dd5d09a2be16b3ba211939dc9537))
* 识别Jessca发票DOC费用 ([a7e61ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/a7e61ef7bc666dbd58bde5a81eb17fe44fc85dd9))
* 语言下拉框置顶、宽度对齐触发器 ([d3c327d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/d3c327d8504a47c8c0b23aaa7ff7b52a75dd96cf))
* 调整 Draft Packing 菜单归属 ([92bcb2d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/92bcb2de46a6c09d3b612891f5a78554c603d5ab))
* 调整 Eric 核对结果文案 ([869775d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/869775db8dc83ec439c07e10e2d7d9f1247841e8))
* 调整 Gitea 部署脚本检查范围 ([c6cf1d6](http://172.16.48.208:3001/luenthai-ai/TOS/commit/c6cf1d6ba91f7164367db1047c7c06de96e9b13d))
* 调整 Jane 成品表排序 ([57fbf68](http://172.16.48.208:3001/luenthai-ai/TOS/commit/57fbf683e0e8cda19cb8efdd1468dfc610c04539))
* 调整 Jessca TC INV 核对结果展示 ([1d803ef](http://172.16.48.208:3001/luenthai-ai/TOS/commit/1d803eff1b5d4c46c999c581cba6db77ce9233a2))
* 调整 Lucia 财务页面文案 ([40e2f0e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/40e2f0ebac88ba3647beb1c6f1749a63bb2433f6))
* 调整 TC INV 核对矩阵布局 ([b58c40e](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b58c40e83adc43d50f57e501efe93353c0400b31))
* 调整Sophia Tina报表生成逻辑 ([6998d15](http://172.16.48.208:3001/luenthai-ai/TOS/commit/6998d1579505896043e3b94ef8ad02e6d868bfce))
* 调整前端模块文案 ([731d77b](http://172.16.48.208:3001/luenthai-ai/TOS/commit/731d77be526ddf8cd8a89b0d88fb914ff5ebe2a5))
* 运行模式非打包环境下显示'浏览器'替代'开发/预览' ([42d73a7](http://172.16.48.208:3001/luenthai-ai/TOS/commit/42d73a758eda99f3b7876f6fd4da29c2278dd9a1))
* 返回安装包下载文件大小 ([857e7ff](http://172.16.48.208:3001/luenthai-ai/TOS/commit/857e7ffbf122f8a37bdb0099463cbc1b22174c02))
* 返回自动化归档文件下载地址 ([63d9bf3](http://172.16.48.208:3001/luenthai-ai/TOS/commit/63d9bf37b13431a0319290a428aef7e1091b9eb6))
* 避免版本记录缓存提交循环写入 ([b04b31d](http://172.16.48.208:3001/luenthai-ai/TOS/commit/b04b31d8534b8d99518dc963a2ab2e2125f51cac))
* 隐藏浏览器环境更新状态徽标 ([11d5850](http://172.16.48.208:3001/luenthai-ai/TOS/commit/11d5850c82615b2bfd7de3a9d17ee6340652fad8))
