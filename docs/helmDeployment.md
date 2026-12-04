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

Harbor 基础镜像可在根目录 `dockerConfig.mk` 中配置 `BUN_IMAGE = harbor.netnic.cn/ai-hub/bun:1.4.5`。构建使用的 APT 主仓库已切换到清华镜像。完整参数见 [values.yaml](../charts/toonflow/values.yaml)。
