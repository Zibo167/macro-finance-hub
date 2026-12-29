# 本人研究服务 · 第三轮 A

这个 Python 3.11+ 标准库服务只绑定 `127.0.0.1`。本地单进程运行，以内存维护会话和登录失败窗口。它可独立响应 `/api/private/*`，也可同源提供本项目静态导出的 `out/`。公开构建没有启动服务的步骤，也没有读取快照的代码。A 只交付 API 和 TypeScript 契约，私人页面由 B 接入。

随包的 `local_workspace.py` 是本人单独使用的离线预览器。不要将其端口转发、对外发布或作为本站登录入口。正式服务不读取压缩包，不需要 Choice、7-Zip、外部 Python 包或联网取数。解压不会建立网站会话。

## 本机首次使用

以下命令仅供本人在受控目标机执行。从项目根目录开始，示例目录请替换为实际的本地专用目录。

1. 本人自行在项目外解包。保留备份，先核对已有快照、增量、导入和笔记。不要向开发助手提供凭据、库文件、查询结果或解密材料。
2. 分开设置配置、快照和可选写入目录。限制配置目录仅本人和私人服务账号读写，快照和笔记仅授予服务读取权限。Windows 请核实 NTFS ACL 与父目录继承，其他平台可用专属账号和 0700 目录。公开站账号无私有目录权限。不要通过链接、共享盘、同步软件或日志暴露文件。
3. 只在本机交互终端初始化独立的高强度网站口令。关闭终端录屏和会话记录。口令长度为 15 至 256 个字符，输入两遍，不回显。推荐启用第二因素。

```powershell
$env:MACRO_PRIVATE_CONFIG_DIR = 'D:\Private\MacroConfig'
python -B scripts/private-server/manage_private.py init-auth --totp
python -B scripts/private-server/manage_private.py stage-snapshot 'D:\Private\ChoiceV3'
python -B scripts/private-server/manage_private.py status
python -B scripts/private-server/manage_private.py serve --static-dir out --port 8765
```

- 每条命令也可单独使用 `--config-dir` 覆盖环境变量。无配置启动 `serve` 时，健康检查显示未配置，私人接口返回 503。使用静态预览前先运行 `npm.cmd run build`。省略 `--static-dir` 只提供 API。端口 0 动态分配。按 Ctrl+C 停止服务。
- 打开 `http://127.0.0.1:8765/`，端口随启动参数改变。Host 必须一致，不能改用 localhost。可检查 `/api/private/health`。A 的公开静态页面保持第二轮界面。
- `init-auth` 仅首次创建，已有配置拒绝覆盖。口令经 16 字节随机盐、scrypt（N=131072，r=8，p=1）处理，仅保存盐和结果。参数参考 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt)。每次验证约需 128 MiB，单进程串行执行。
- 带 `--totp` 时将首次显示的 Base32 密钥直接录入本人验证器，之后不再显示。按 [RFC 6238](https://www.rfc-editor.org/rfc/rfc6238) 使用 SHA-1、6 位动态码、30 秒步长，接受前后各一步，成功后记录已消费步号以防重放。验证所需第二因素密钥保存在受控的 `auth.json`，须按凭据级别保护配置目录和备份。不启用时省略该选项。
- 只运行一个服务进程。系统时间须准确。未来若获准使用 HTTPS 反代，可传 `--origin https://主机名`，精确转发同源 Host 与 Origin，启用 Secure。也可用 `--secure-cookie` 强制 Secure。服务不信任转发头、不终止 TLS。此阶段未开放远程访问。反向代理仍需单独配置 HTTPS、限流、请求尺寸和超时、禁止缓存并关闭私人路径的访问日志与请求体记录。

## 完整快照与回退

`stage-snapshot` 接收直接包含数据库和清单的目录。候选目录必须是停止写入、独立留存的完整版本。切换期间请暂停其他写入者，运行时不要原地修改或替换已发布文件。更新请准备新目录。

```powershell
# 首次已有独立旧库或增量时，使用此命令代替首次 stage-snapshot
python -B scripts/private-server/manage_private.py stage-snapshot 'D:\Private\ChoiceV3' --old-dir 'D:\Private\Previous' --user-dir 'D:\Private\Notes'
# 需要恢复上一次已验证的版本时执行
python -B scripts/private-server/manage_private.py rollback
```

- 校验逻辑按随包两项脚本移植，本服务运行时无须交接包。检查 manifest 指定的 5 个 SHA-256、侧车、SQLite 完整性与外键、四张 CSV 全部行列、目录覆盖、16 项概览和 24 项公式。生产命令固定要求原始 94 项和 57,179 条、派生 24 项和 14,125 条、概览 16 项。测试代码的 `strict=False` 仅放宽规模，生产命令无跳过开关。
- 首次可用 `--old-dir` 指定独立旧库。已激活后直接使用当前库。`--user-dir` 指定附加数据及笔记，路径随状态保留。其中 `observations.csv` 至少含 `series_id,obs_date,value`，或提供 `choice.sqlite3` 的 observations 表。其他笔记只核摘要，不参与计算。压缩包请另存。该目录内容和所有旧版本均保留。
- 报告以 `series_id + obs_date` 去重。added、unchanged、changed、old_only 统计新增、一致、值或口径变化、仅旧版有的键。conflicts 单独统计多来源异值或口径、版本冲突，可与上述类别重叠，不能将五项加总。保留各原件供本人核对。读取只指向本次验证通过的整份快照，不叠加或改写来源，不自动补数。命令仅输出计数及能否回退。
- 通过只读连接核验，切换持有独占文件锁。新指针写入同目录临时文件并刷新到磁盘后，复核原库、候选、笔记及旧指针，再通过 `os.replace` 原子替换 `state.json`。发现变化或校验失败则停止，原指针不动。请停止写入，保留差异，重新对账。每次已授权读取核对激活摘要，异常时暂停供数。
- `rollback_ready=true` 才有已核验的前一版本。回退会重验其留存摘要和完整性。当前库损坏时可回退到有效旧版，损坏版本不再作为回退目标。旧库若只有原始表、缺少 V3 结构或计数，仅用于对账，不能直接激活。历史目录从不自动删除。未来版本若规模改变，请随版本更新验收基线，勿删记录凑数。

## 同源 API

下列路径均带前缀 `/api/private`。请求只用 HTTPS 反代的指定源或本机精确源。每个 POST 须带该源的 Origin、`Content-Type: application/json`、`X-Private-CSRF` 及浏览器自动管理的 Cookie。正文最多 8192 字节，不接收 URL 凭据、重复参数、自定义 SQL 或跨域调用。

| 方法与路径 | 传入 | 返回或行为 |
| --- | --- | --- |
| GET `/health` | 无 | service、configured、authConfigured、snapshotReady。最后一项只检查已登记状态、文件类型、大小及侧车，不读库内容 |
| GET `/auth/session` | 无 | 匿名返回 authenticated=false 和 csrfToken，设置 5 分钟预认证 Cookie。登录后返回本人角色、会话令牌、空闲和绝对时限，以及剩余绝对有效秒数 absoluteRemaining。刷新不会重置绝对时限 |
| POST `/auth/login` | password，可选 totp | 用预认证或当前会话的 CSRF 验证。成功轮换本会话（允许多设备并行登录），返回全新 csrfToken 与 expiresIn，签发 HttpOnly 的 macro_private_sid |
| POST `/auth/activate` | initialPassword、activationCode、newPassword、confirmPassword | 仅全新认证库且 24 小时一次性激活窗口开启时可用。以 Argon2id 校验初始口令与激活码组合，创建 owner 账号后清空校验值、封存窗口并返回 204（不自动登录，须用新密码重新登录）。已有账号返回 409 |
| POST `/auth/change-password` | currentPassword、newPassword、confirmPassword | 仅已登录 owner 可用。重验当前密码后更新 scrypt 哈希（保留原有 TOTP 绑定），撤销全部设备的旧会话并返回 204，所有设备均需使用新密码重新登录 |
| POST `/auth/logout` | 空对象 | 撤销会话并清除 Cookie |

### V4.1 一次性网页激活部署任务（无需本人进入终端）

在全新的受控主机完成 HTTPS 同源反代（`/api/private/` -> `127.0.0.1:8765`）且确认无已有 `auth.json` 后，由受信发布作业执行一次（严禁放入应用启动脚本）：

```powershell
pip install -r scripts/private-server/requirements.txt
python -B scripts/private-server/manage_private.py stage-activation 'D:\Protected\first-use.json' --host macro.zibo-zhou.top
```

任务完成后立即移除临时校验文件挂载。若 24 小时窗口过期且从未激活成功、且校验材料仍安全，可加 `--renew-expired` 重开一次。若认证目录已存在正式 `auth.json`，该命令拒绝覆盖，本人直接登录并在网页“账户安全 → 修改密码”完成改密。
| GET `/overview` | 可选 month，YYYY-MM | items 与 availableMonths。默认逐项最新，统一月不借月。previousPeriod 为前一日历月，previousCalendarMonth 是该月值 |
| GET `/catalog` | 可选 kind、topic、frequency、q、batch | items 分 raw 和 derived，批次筛选只查原始目录 |
| GET `/series` | code，可选 start、end、limit | meta、observations、gaps、stats。limit 在 1 至 10000 内，取最近 N 条后升序返回 |
| POST `/compare` | codes，可选 start、end、align、normalize | 1 至 8 个不同指标。series、rows 与口径 warnings |
| GET `/topic` | topic | raw、derived、cards、sections、recommended、caveats 和可选周期轨迹 cycle |
| POST `/export` | 同 compare，省略 normalize | UTF-8 CSV。首行 `# macro-finance-private-v3 ` 后跟 JSON，含频率、单位、来源、对齐方式及历史实时限制 |

- 只有 owner 可用私人数据。空闲 900 秒或总时长 28,800 秒后失效。连续滑动 60 秒内失败 5 次后返回 429 和 Retry-After 秒数。401 需重新认证，403 表示权限、同源或防伪检查未通过，404 表示无此路由或资源，503 表示未配置或暂不可用。参数、体积和类型错误分别返回 400、413、415。错误消息不带请求内容。所有私人响应均禁缓存。
- start、end 按闭区间和观察期交集筛选，接受年、月、日和 YYYY-Qn。exact 按相同 period 对齐并保留并集空值。monthly_eom 取区间内每月最后有效日或周，月值保持，季值只落季末月。raw_overlay 保留独立轴，rows 为空，导出长表。其余模式导出宽表。缺口不插补。标准化以区间内每列首个非空非零值为 100。披露实际 obsDate，派生月值不虚构日历日。
- gapSlots 仅数首末期之间的月季空档。prev 是上一个有效值，区别于概览的前一日历月。统计采用样本标准差、线性插值分位数和不大于最新值的有效样本占比（0 至 100）。经济周期象限以工业增加值同比、CPI 同比相对上一个月的变化划分，另列订单库存差、12 个月社融合计和月末期限利差。所有数据仅作事后研究。

## B 阶段与验证

本机界面联调先运行 `npm.cmd run build`，再在交互终端运行 `python -B scripts/private-server/tests/run_fixture.py --with-site`。按提示设置一次性测试口令并打开打印的回环地址。此入口忽略正式配置，临时生成 94 项原始、24 项派生和 16 项概览的短样本。重新构建后刷新即可。按 Ctrl+C 停止并清理，勿用于真实数据。

见 `src/lib/private/{topics,types,client,workbenchAdapter}.ts`。浏览器使用同源封装，禁止在公开检索、共享缓存、URL 或存储中保存私人结果。先确认会话，再请求数据。图表取服务端口径，工作台用 `toPrivateWorkbenchSource` 直接传给独立 ModelPanel。多条独立轴按 code 分开，日周频保留交易日期。退出和切换时取消请求、清除界面与在途模型结果，释放下载 URL。用户选择下载后，文件属于敏感本地副本。

```powershell
python -B -m unittest discover -s scripts/private-server/tests -v
npx.cmd tsc --noEmit
npm.cmd run test
npm.cmd run build
python -B scripts/private-server/tests/check_export.py
git diff --check
```

测试只使用临时合成目录、随机凭据和本机回环端口。夹具在 `.handoff` 的临时目录内模拟互相独立的站点、配置及快照，自动清理。正式目录策略没有测试路径例外。Vitest 的公开模型回归沿用第二轮 Python 科学包环境，私人服务本身仅使用标准库。构建后检查遍历导出、逐字节验证静态资源和公开官方数据，并监视 SQLite 打开次数。
