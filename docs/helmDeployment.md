# Toonflow-app：Helm 部署命令

从 Toonflow-app 项目根目录执行。不用 Ingress，不用额外数据库；配置、插件和项目保存在 PVC。模型 API Key 在部署后打开 **设置 → 文本模型 / 媒体模型** 配置。

## 1. 首次准备

```bash
docker login harbor.netnic.cn
kubectl create namespace toonflow --dry-run=client -o yaml | kubectl apply -f -
kubectl create secret generic harbor-secret -n toonflow \
  --type=kubernetes.io/dockerconfigjson \
  --from-file=.dockerconfigjson="$HOME/.docker/config.json" \
  --dry-run=client -o yaml | kubectl apply -f -
cp charts/toonflow/valuesExample.yaml valuesLocal.yaml
vi valuesLocal.yaml
```

`image.tag` 填已经推送的镜像版本；`persistence.storageClass` 示例使用 `openebs-lvm`，按集群实际情况修改。需要构建镜像时执行：

```bash
make docker IMAGE_TAG=20261201-2
```

## 2. 安装 / 更新

```bash
helm upgrade --install tf charts/toonflow -n toonflow \
  -f valuesLocal.yaml --wait --timeout 15m
kubectl get pods,svc,pvc -n toonflow
```

浏览器打开 **`http://服务器IP:30300`**，在设置里配置模型，然后选择工作区 `/app/data/workspaces/myProject`。节点端口可通过 `service.nodePort` 修改。当前独立服务没有业务登录鉴权，先仅在可信内网放行端口。

## 3. 看日志

```bash
kubectl logs -n toonflow deployment/tf-toonflow -c workspace
kubectl logs -n toonflow deployment/tf-toonflow -c toonflow
```

更新时使用新的镜像标签，修改 `valuesLocal.yaml`，重新执行第 2 步即可。服务固定单副本，升级短暂中断；更新前备份 PVC，不要删除数据卷。需要接入原有 PVC 时填写 `persistence.existingClaim`。以后使用 Caddy，将域名反向代理到 `服务器IP:30300`；对公网开放前在 Caddy 设置访问认证。

已有 release 可在项目根目录一键升级：

```bash
make deploy
# 或指定镜像标签与目标架构。
make deploy IMAGE_TAG=20261204-2 PLATFORM=linux/amd64
```

依次执行 `git pull --ff-only`、`make docker` 构建推送、`helm upgrade --reuse-values --wait`。默认标签取自拉取后的 Git 提交号，任一步失败即停止，不会强制重置或暂存本地修改。提前登录 Harbor，准备 `toonflow` namespace 中的 `harbor-secret`，并配置 Git 上游和 kubectl 上下文。默认 `release=tf`、`namespace=toonflow`、`deployTimeout=15m`，可在命令行覆盖。

此命令保留线上 values，仅覆盖镜像仓库、标签及 `imagePullSecrets[0].name`，不会读取 `valuesLocal.yaml`。修改其他配置时按第 2 步传入文件；初次部署也使用第 2 步。执行前等待生成任务结束并备份 PVC；数据卷中的模型配置与自定义供应商随数据保留。

Harbor 基础镜像可在根目录 `dockerConfig.mk` 中配置 `BUN_IMAGE = harbor.netnic.cn/ai-hub/bun:1.4.5`。构建使用的 APT 主仓库已切换到清华镜像。完整参数见 [values.yaml](../charts/toonflow/values.yaml)。
