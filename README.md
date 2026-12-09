# 松柏杯正赛与递补工作台

松柏杯是一场虚构网球赛。这个工作台用赛事工作人员交接的原始记录重建报名、正赛名单和首轮对阵。它只使用本地合成数据。所有分钟数都以同一赛务日的开始为零点。

## 运行

需要 Node.js 22 或更新版本。安装锁定依赖用 npm ci。npm test 编译项目并运行测试，npm run acceptance 用一个临时目录办理初版和递补名单、分片复算并对照原件。npm run build 后可用 npm run desk -- <操作> 调用工作台。

## 原件和规则

赛务规则是 JSON 对象，包含 event、issuers 和 divisions。每组独立设置 id、slots、protectedSlots、inviteSlots、opens 和 closes。slots 为 2 至 128 之间的二次幂。受保护与外卡名额之和须小于总席位。报名窗口包含 opens，排除 closes。

清单 JSON 的 files 数组每项给出唯一的短标签 name 和相对清单目录的 file 路径。保留标签、原件和清单，以便查回签发时引用的字节。可用 --width 改变读块字节数，默认 65536。每条记录由十进制 UTF-8 字节长度、冒号、JSON 内容与一个逗号组成，记录之间无换行或空格。头为 kind=open、schema=1 和 event、issuer、edition。尾为 kind=close、count 和 body，后者是全部业务记录 JSON 内容字节拼接后的 SHA-256 十六进制摘要。测试的 material.ts 包含合成样本和用 makeFile 生成原件的例子。

报名 kind=enter 的字段为 id、division、version、at、name、lane、rank 和 citation。lane 为 direct、protected 或 invite。普通报名的 citation 是 null，其余通道必须附编号。撤回 kind=withdraw 只有 id、division、version 和 at。当前编号按组和报名人递增，原经办方保有更正权。同一个引用编号不能被另一份报名占用。摘要损坏、尾部截断、来源版本竞争及相同版本的冲突应交给经办人处理，影响正式签发。可明确归因的业务拒绝，例如在截止分钟提交更正，会出现在预览里，其他无争议报名仍可使用。

## 签发与递补

| 操作 | 参数与结果 |
| --- | --- |
| preview | --rules 与 --sources。查看可签发状态、全部来源、未接收原因、初始分组与对阵。 |
| trace | --rules、--sources、--entrant 与 --division。查看报名版本、旧原件范围和当前席位或候补位置。 |
| issue | --rules、--sources、--name、--minute 与 --out。生成一份新的初版档案，输出路径必须不存在。 |
| withdraw | --chain、--sources、--withdrawals、--name、--minute 与 --out。先按原件复算上一份档案，再签发包含新版本的独立文件。 |
| verify | --chain 与 --sources。逐份重建档案并报告首个不合的字段路径。 |
| compare | --chain、--from 与 --to。列出两个签发版本之间的席位人员和对阵变化。 |
| credits | --chain、--name 与 --division。列出当前已占用席位的来源摘要、记录范围与入围通道。 |
| original | --chain、--sources、--name、--division 与 --seat。按原件摘要及记录字节范围核对席位对应的报名记录。 |

初版必须等全部组的窗口关闭后签发。各通道按更好的排名、更早的报名分钟、再按编号排序。保护与外卡通道实收人数少于其上限时，剩余名额转给普通通道。尚未填补的普通席位保留空位。对阵位置依编号固定。只有一位参赛者的对阵显示轮空晋级。

递补通知的 JSON 为对象数组，每项包含 division、id、reference 和 minute；整组通知晚于上一份签发，且须在拟签发的分钟前到达。递补先选原通道第一位仍可用的候补，再选普通候补。同一批也要退赛的候补不能在中途上位。无可用人时相应位置空出。新版本保留原有席位号并重新计算受影响对阵。历史档案的摘要是材料核对值，组织方应另行保存最初收到的档案和赛务规则。

指令正常退出码为 0。预览或追溯遇到无法签发的材料时仍输出诊断并以 2 退出。复算发现归档内容与重新办理结果有差异时以 3 退出。参数、文件或签发失败以 1 退出，并将原因写到标准错误。
