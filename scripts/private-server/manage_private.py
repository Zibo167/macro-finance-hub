"""本机私人研究库管理。命令行从不接受密码、激活码或第二因素密钥。"""
import argparse
import getpass
import json
import os
from pathlib import Path
import sys
import warnings

from auth import Auth, init_auth, stage_activation
from paths import private_dir
from server import PrivateServer
from snapshot_manager import SnapshotError, SnapshotManager


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse normally echoes unrecognized arguments.
        self.print_usage(sys.stderr)
        self.exit(2, "参数错误，请查看 --help。请勿在命令行传入口令或激活码。\n")


def _config(parser):
    parser.add_argument("--config-dir", type=Path, default=argparse.SUPPRESS,
                        help="项目外专用配置目录，也可设 MACRO_PRIVATE_CONFIG_DIR")


def _arguments(argv):
    parser = Parser(description=__doc__, allow_abbrev=False)
    _config(parser)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, desc in (("init-auth", "应急工具：交互创建本人账号"),
                       ("stage-activation", "一次性发布任务：导入首次激活校验文件开启 24 小时窗口"),
                       ("stage-snapshot", "校验并切换完整快照"),
                       ("rollback", "复核并回退至前一版"),
                       ("status", "检查配置、激活窗口与快照"),
                       ("serve", "启动本机回环服务")):
        sub = commands.add_parser(name, help=desc, allow_abbrev=False)
        _config(sub)
        if name == "init-auth":
            sub.add_argument("--totp", action="store_true", help="生成仅显示一次的验证器密钥")
        elif name == "stage-activation":
            sub.add_argument("verifier_file", type=Path, help="受保护的 first-use.json 绝对路径")
            sub.add_argument("--host", default=os.environ.get("PRIVATE_HOST", "macro.zibo-zhou.top"),
                             help="目标站点精确主机名（默认 PRIVATE_HOST 或 macro.zibo-zhou.top）")
            sub.add_argument("--renew-expired", action="store_true",
                             help="仅在先前窗口已过期、未消费且无账号时重开一次 24 小时窗口")
        elif name == "stage-snapshot":
            sub.add_argument("candidate", type=Path, help="本人已解出的完整快照目录")
            sub.add_argument("--old-dir", type=Path, help="首次接入时需核对的独立旧库")
            sub.add_argument("--user-dir", type=Path, help="附加写入与笔记目录")
        elif name == "serve":
            sub.add_argument("--port", type=int, default=8765, help="默认 8765，0 为随机端口")
            sub.add_argument("--static-dir", type=Path, help="本项目的 out 目录")
            sub.add_argument("--origin", help="反向代理的固定 HTTPS 源（如 https://macro.zibo-zhou.top），仍仅监听回环")
            sub.add_argument("--secure-cookie", action="store_true", help="强制标记 Secure")
            sub.add_argument("--trust-proxy", action="store_true",
                             help="仅当所有入站经受信 HTTPS 代理且覆盖 X-Forwarded-Proto 时启用")
            sub.add_argument("--proxy-secret-file", type=Path,
                             default=Path(os.environ["MACRO_PRIVATE_PROXY_SECRET_FILE"]) if os.environ.get("MACRO_PRIVATE_PROXY_SECRET_FILE") else None,
                             help="隧道共享校验密钥文件绝对路径（防绕过同源网关直连）")
    return parser.parse_args(argv)


def _enroll(directory, totp):
    if not sys.stdin.isatty() or not sys.stdout.isatty() or not sys.stderr.isatty():
        raise ValueError("需要交互终端")
    if (directory / "auth.json").exists():
        raise FileExistsError()
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        password = getpass.getpass("设置网站专用口令（15–256 个字符） ")
        if password != getpass.getpass("再次输入 "):
            raise ValueError("两次输入不一致")
    secret = init_auth(directory, password, totp=totp)
    if secret:
        print("请在本机验证器录入以下 Base32 密钥（SHA1、6 位、30 秒），仅此一次显示。")
        print(secret)
    print("本人账号已创建。")


def main(argv=None):
    args = _arguments(argv)
    try:
        config = getattr(args, "config_dir", None) or os.environ.get("MACRO_PRIVATE_CONFIG_DIR")
        directory = private_dir(Path(config)) if config else None
        if args.command == "serve":
            with PrivateServer(directory, args.port, static_dir=args.static_dir,
                               origin=args.origin, secure_cookie=args.secure_cookie,
                               trust_proxy=args.trust_proxy,
                               proxy_secret_file=args.proxy_secret_file) as server:
                print("私人服务仅监听 127.0.0.1，端口", server.server_port, "。按 Ctrl+C 停止。", flush=True)
                server.serve_forever()
            return 0
        if not directory:
            print("请指定项目外的 --config-dir 或 MACRO_PRIVATE_CONFIG_DIR。", file=sys.stderr)
            return 2
        if args.command == "init-auth":
            _enroll(directory, args.totp)
            return 0
        if args.command == "stage-activation":
            result = stage_activation(directory, args.verifier_file, args.host,
                                      renew_expired=args.renew_expired)
            print(json.dumps({"windowOpened": True, **result}, ensure_ascii=False, allow_nan=False))
            return 0
        manager = SnapshotManager(directory)
        if args.command == "status":
            host = os.environ.get("PRIVATE_HOST", "macro.zibo-zhou.top")
            auth_svc = Auth(directory, host=host)
            report = {"authConfigured": auth_svc.configured(),
                      "snapshotReady": manager.active_dir() is not None}
            if not report["authConfigured"] and auth_svc.activation_active():
                report["activationRequired"] = True
        elif args.command == "stage-snapshot":
            report = manager.stage(args.candidate, old_dir=args.old_dir, user_dir=args.user_dir)
        else:
            report = manager.rollback()
        print(json.dumps(report, ensure_ascii=False, allow_nan=False))
        return 0
    except KeyboardInterrupt:
        return 130
    except FileExistsError:
        print("目标已存在，未覆盖。", file=sys.stderr)
    except SnapshotError:
        print("快照校验或一致性检查失败。请确认独立完整快照，停止并发写入后重新对账。", file=sys.stderr)
    except (ValueError, EOFError, getpass.GetPassWarning, OverflowError) as exc:
        print(str(exc) or "请检查独立目录、端口、来源或本机交互输入。", file=sys.stderr)
    except Exception:
        print("操作未完成，请检查本机权限和配置。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
