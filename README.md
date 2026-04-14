# Multi-Codex Orchestrator

一个基于 `Codex SDK` 的多 Code Agent 协同编程系统，用来把复杂工程任务拆成多个可并行、可恢复、可验收的 patch 交付单元。

它不是“再造一个 Agent”，而是一个控制平面：

- `Manager Codex` 负责理解任务、拆解子任务、管理依赖、review、验收和推进节奏
- `Worker Codex` 在独立 `git worktree` 中完成局部模块开发并提交 patch
- `Repair Codex` 在失败上下文内做最小修复
- `Conflict Resolver Codex` 在 integration worktree 中解决 patch 冲突

核心目标：

- 提高复杂工程任务的并行解决效率
- 降低单一 Code Agent 的上下文负担
- 让多 Agent 协作单位从“自然语言聊天”变成“结构化工件 + patch”

## What This Project Solves

单个强 Agent 很擅长解决局部问题，但在复杂工程里会逐渐遇到这些问题：

- 上下文越来越重，推理质量下降
- 模块之间互相干扰，容易误改
- 出错后只能大范围重跑，成本高
- 多 Agent 并行时缺少可靠的协作协议

这个项目的设计选择是：

1. 协作单位必须是结构化 artifact，而不是“我改好了”  
2. 并行单位必须是独立 `worktree`，不是共享目录  
3. 失败恢复必须是最小 repair loop，不是整条流水线重跑  
4. Manager 只推进“已验证、已审查、可集成”的 patch  

## Architecture

```mermaid
flowchart TD
    A["TaskInput"] --> B["Manager Codex"]
    B --> C["TaskSpec"]
    C --> D["SubTask 1"]
    C --> E["SubTask 2"]
    C --> F["SubTask N"]
    D --> G["Worker Worktree"]
    E --> H["Worker Worktree"]
    F --> I["Worker Worktree"]
    G --> J["PatchBundle + TestReport + WorkerReport"]
    H --> J
    I --> J
    J --> K["Manager Review"]
    K -->|approved| L["Integration Worktree"]
    K -->|needs_repair| M["Repair Loop"]
    K -->|blocked| N["Blocked Escalation"]
    L --> O["Global Test"]
    O --> P["Final Verdict"]
```

## Core Ideas

### 1. Artifact-first collaboration

Agent 之间不直接依赖自由文本协作，而是传递这些结构化工件：

- `TaskSpec`
- `SubTaskSpec`
- `PatchBundle`
- `TestReport`
- `ReviewVerdict`
- `FailureReport`
- `BlockedEscalationPlan`

### 2. Worktree-first parallelism

每个 worker：

- 从同一个 `base commit` 出发
- 拥有独立 `git worktree`
- 拥有独立线程、日志、patch 和测试结果
- 最终只把 patch 交给 integration 控制面

### 3. Deterministic verification

worker 可以在自己的上下文里自由思考，但真正决定能不能推进的，是控制平面执行的确定性验证：

- 局部验证：`localVerificationCommands`
- 全局验收：`globalTestCommands`
- review verdict：`approved / needs_repair / rejected`

### 4. Dependency-aware scheduling

`TaskSpec` 支持显式 `dependencies`。调度器会：

- 按 DAG 波次推进 subtasks
- 只在依赖已批准后启动 dependent worker
- 在 dependent worker 的局部验证里先 apply 依赖 patch，再跑 scoped tests

这让“上游模块先过、下游模块再收敛”成为真实控制流，而不是 prompt 里的口头约定。

### 5. Repair loop instead of restart

失败后不会直接重跑全流程，而是：

- 先写出失败报告
- 把失败上下文喂给 repair agent
- 只修最小范围
- 重新跑最小测试
- 通过后再进入 review / integration

## Current Capabilities

已经实现：

- Manager / Worker / Repair / Conflict Resolver 多角色协作
- `TaskSpec` 规划与 `integrationOrder` 管理
- `git worktree` 隔离并行执行
- `run-state.json` 持久化
- `threadId / repairThreadIds / lease` 持久化恢复
- `blocked escalation`
- `patch conflict resolver`
- `review -> repair -> re-review` 多轮修复闭环
- dependency-aware local verification
- deterministic integration + global test

## Repository Structure

```text
multi-codex-orchestrator/
├─ src/
│  ├─ cli.ts
│  ├─ orchestrator.ts
│  ├─ codex-runtime.ts
│  ├─ git.ts
│  ├─ state-store.ts
│  ├─ artifacts.ts
│  ├─ schemas.ts
│  └─ types.ts
├─ tests/
├─ skills/
├─ runs/
├─ package.json
└─ README.md
```

## Installation

### Requirements

- Node.js 18+
- Git
- 一个可用的 Codex / OpenAI API 访问环境

### Install dependencies

```bash
npm install
```

## Configuration

通过环境变量配置运行时：

```bash
CODEX_API_KEY=your_api_key
CODEX_MODEL=gpt-5.4
CODEX_BASE_URL=https://your-compatible-endpoint.example.com
```

最少需要：

- `CODEX_API_KEY`

可选：

- `CODEX_MODEL`
- `CODEX_BASE_URL`

## Task Input Format

控制面接收一个 `task.json`，最小格式如下：

```json
{
  "repoPath": "F:/path/to/target-repo",
  "goal": "Implement a feature or fix a complex engineering task.",
  "acceptanceCriteria": [
    "The new behavior works.",
    "The repository tests pass."
  ],
  "constraints": [
    "Do not add new dependencies."
  ],
  "globalTestCommands": [
    "npm test"
  ],
  "maxWorkers": 4,
  "maxRepairAttempts": 2,
  "maxBlockedEscalations": 1,
  "maxConflictResolutionAttempts": 1,
  "model": "gpt-5.4",
  "managerReasoningEffort": "high",
  "workerReasoningEffort": "medium"
}
```

关键字段：

- `repoPath`: 目标代码仓库路径
- `goal`: 总目标
- `acceptanceCriteria`: 最终验收标准
- `constraints`: 实现约束
- `globalTestCommands`: 只在 integration 阶段运行的全局测试
- `maxWorkers`: 并发 worker 数
- `maxRepairAttempts`: 单 subtask 最大 repair 次数

## Usage

### Run a new task

```bash
npm run dev -- path/to/task.json
```

或：

```bash
npm run dev -- --task path/to/task.json
```

### Resume an interrupted run

```bash
npm run dev -- runs/<run-id>
```

也可以直接传 `run-state.json`：

```bash
npm run dev -- runs/<run-id>/run-state.json
```

或者显式使用：

```bash
npm run dev -- --resume runs/<run-id>
```

CLI 会输出：

- `runId`
- `outputDir`
- `baseCommit`
- `finalStatus`
- `finalVerdict.summary`

## Artifacts

每次运行都会在 `runs/<run-id>/` 下产出完整工件：

- `task-input.json`
- `task-spec.json`
- `repo-context.md`
- `run-state.json`
- `subtasks/<id>/work-order.json`
- `subtasks/<id>/worker-report.json`
- `subtasks/<id>/patch.diff`
- `subtasks/<id>/test-report.json`
- `subtasks/<id>/failure-report.json`
- `subtasks/<id>/blocked-report.json`
- `subtasks/<id>/escalation-plan.json`
- `subtasks/<id>/review-verdict.json`
- `integration/conflict-report.json`
- `integration/conflict-resolution-report.json`
- `integration/global-test-report.json`
- `final-verdict.json`

`run-state.json` 是恢复执行和 lease 管理的核心状态文件。

## Reliability Work Already Implemented

### Resume and recovery

- 恢复 planning 之后的任意阶段
- 复用已有 manager / worker / repair thread
- 复用已产出的 patch / test report / review verdict
- repair 中断后继续最后一个 repair thread，而不是重新创建 worker

### Review-driven repair

`ReviewVerdict=needs_repair` 不再直接终止，而是进入真正的多轮 repair 流程，直到：

- `approved`
- `blocked`
- `rejected`
- 达到 repair 次数上限

### Dependency-safe execution

- subtasks 可以显式声明 `dependencies`
- dependent worker 只会在依赖 subtasks 已批准后运行
- dependent worker 的 scoped verification 会先应用依赖 patch

### Conflict resolution

integration 阶段如果 patch 应用失败：

- 生成冲突报告
- 调起 conflict resolver
- 在 integration worktree 中原地修复
- 不重跑全部 subtasks

## Validation

### Automated regression tests

```bash
npm test
```

当前回归测试覆盖：

- patch conflict resolver 路径
- dependency-aware verification
- review-triggered repair loop
- TaskSpec dependency normalization

### Real benchmark tasks already validated locally

1. 小型 2D 游戏引擎任务  
结果：5 个子任务全部批准并集成，最终 `7 / 7` 测试通过

2. 小型电子表格公式引擎任务  
结果：前 4 个子任务成功集成，最终达到 `11 / 15` 测试通过，并暴露出“厚子任务需要 manager 二次拆分”的真实瓶颈

这两个 benchmark 说明：

- 控制面已经具备真实的多 Agent 调度能力
- 系统已经能收敛中等复杂度依赖链
- 当前最值得继续优化的方向，是失败后自动二次拆分厚子任务

## Limitations

当前仍然是一个工程型 MVP，不是最终产品。已知限制包括：

- Manager 的自动二次拆分策略还不够强
- 复杂状态型模块仍可能被拆得过厚
- benchmark target repos 目前是外部输入，不随本仓库一起分发
- 还没有队列服务 / Web UI / 可视化监控面板

## Roadmap

下一阶段最值得补强的能力：

- Manager 对 rejected / thick subtask 的自动 re-plan
- 更细粒度的 subtask lint 与 split heuristics
- task queue 与并发资源池
- integration promote 流程
- Web UI / run dashboard / trace viewer
- benchmark suite 标准化

## Why This Repo Matters

这个项目最重要的价值，不是“让多个 Agent 一起说话”，而是把多 Agent 编程系统真正拉进工程控制面：

- 有结构化协议
- 有 worktree 隔离
- 有状态持久化
- 有 repair 闭环
- 有 dependency-aware verification
- 有 deterministic integration

也就是说，它已经不是概念演示，而是一套可以持续迭代的多 Agent 编程基础设施原型。
