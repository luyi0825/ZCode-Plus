# Agent Bot

Host 侧常驻智能体（bot）、会话（chat）、群聊与协作邮件的唯一状态所有者。Renderer 只经 RPC 读写，不直连文件。

- 状态只落 `<dataBaseDir>/agent-bots/`。会话内容归 CLI 的 task，域里只记 chat 与 taskId 的映射，不复制会话，也不保存会话当前使用的模型。
- ask 的状态只在 asks.json 里修改，并且只在它仍是 pending 时迁移；迟到的终态、已取消或已过期的 ask 不产生回信。
- 唤醒一轮必须先订阅终态再发送。回信取这一轮助手正文的最后一段，取不到时读会话快照兜底。
- status 邮件只落盘、不唤醒；question 与 handoff 才登记 ask 并唤醒。目标 bot 正在等发送方回答时（24 小时内），发送方发来的新邮件被拒绝。
- 目标会话正忙时直接排队，不打断进行中的一轮。
- bot 会话是普通的顶级 task：内置后端以 plan 模式启动；ACP 后端只传注册表 id，由 Host 的建会话门禁解析。
- 全局开关关闭时不可唤醒、不可新建会话，已有会话记录保留。

规格：docs/agent-bot-design.md。删除 bot 不删除它的 task。
