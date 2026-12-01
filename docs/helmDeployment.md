# 使用 Helm 部署 Toonflow-app

本文所有命令从 Toonflow-app 仓库根目录执行。Chart 位于 `charts/toonflow`，版本为 `0.1.0`，要求 Kubernetes 1.24+、Helm 3，以及支持持久卷的 StorageClass。此包部署当前独立 Server/Web 服务，不配置可选多租户服务和相关数据库。

服务在容器的 `3000` 端口提供 Web 和 API，数据保存在 `/app/data`。工作区文件锁及运行状态属于进程内单例，因此固定单副本、使用 Recreate 更新策略，升级有短暂中断。不要手工扩容或让多个 release 共享同一数据卷。Helm 必需元数据使用标准文件名 `Chart.yaml`，其他新文件使用小驼峰命名。

## 1. 构建并推送镜像

默认镜像名 `toonflow/app:latest` 是本地占位，需替换为实际可拉取镜像；生产使用固定版本标签。镜像包含 Bun、FFmpeg、Web、Server 和内置插件。

先在 Harbor 创建 `ai-hub` 项目并授予推送账号写权限，构建机安装 Docker Engine 和 Buildx，再登录：

```bash
docker login harbor.netnic.cn
make docker IMAGE_TAG=20261201-1
kubectl create namespace toonflow
```

命令会构建并推送 `harbor.netnic.cn/ai-hub/toonflow:20261201-1`。当前 Dockerfile 打包 Web/API 和内置插件，因此只提供 `make docker`，不拆分 UI/API 镜像。登录及项目配置完成后可直接执行 `make docker`；默认标签是 Git 提交的 12 位短 SHA，源码归档无 Git 信息时必须显式传入 `IMAGE_TAG`。有未提交修改时标签仍不变，正式发布建议指定唯一标签。

如需修改默认配置，在根目录新建 `dockerConfig.mk`：

```makefile
HARBOR_REGISTRY = harbor.netnic.cn
HARBOR_PROJECT = ai-hub
PLATFORM = linux/amd64
# IMAGE_TAG = 20261201-1
```

也可用 `make docker HARBOR_PROJECT=other IMAGE_TAG=v1.0.0` 临时覆盖，命令行优先。`APP_IMAGE` 可覆盖完整镜像仓库路径（不含标签），`HARBOR_REGISTRY` 只填主机名和可选端口，不含协议和路径。`dockerConfig.mk` 已从 Git 和构建上下文排除；登录凭据使用 Docker 凭据存储，不写入此文件。运行 `make help` 查看入口。

构建使用 [Buildx 的 `--push`](https://docs.docker.com/reference/cli/docker/buildx/build/)，成功后直接推送仓库，不要求产物出现在本地 `docker images` 中。默认目标平台为 `linux/amd64`，ARM 构建机需 builder 支持目标架构或已配置 QEMU；可通过 `PLATFORM` 改为目标节点架构。Harbor 使用自签证书时，需要在构建机及 builder 配置信任证书。

镜像平台须匹配节点架构。使用私有仓库时，在 `toonflow` 命名空间预先创建拉取 Secret，并通过 `imagePullSecrets` 引用。

### Docker pull 成功，但 Buildx 拉取基础镜像超时

当输出显示 `docker-container:multi-platform-builder` 时，构建使用的是独立的 BuildKit 容器，其缓存与 Docker Engine 的本地镜像存储独立。`docker pull oven/bun:1.4.5` 成功，不代表该 builder 能复用这个镜像；它仍可能访问 Docker Hub 拉取元数据并超时。参见 [Docker container driver](https://docs.docker.com/build/builders/drivers/docker-container/)。

如果本机已经成功拉取 Bun 镜像，可以直接将其重新打标签并推送到普通的 Harbor `ai-hub` 项目，无需重新拉取：

```bash
docker login harbor.netnic.cn
docker tag oven/bun:1.4.5 harbor.netnic.cn/ai-hub/bun:1.4.5
docker push harbor.netnic.cn/ai-hub/bun:1.4.5
```

然后在项目根目录的 `dockerConfig.mk` 中添加（保留其他原有配置）：

```makefile
BUN_IMAGE = harbor.netnic.cn/ai-hub/bun:1.4.5
```

同步包含 `BUN_IMAGE` 支持的 Makefile 和 Dockerfile 后重新构建：

```bash
make docker IMAGE_TAG=20261201-1
# 或单次指定，不修改本地配置：
make docker IMAGE_TAG=20261201-1 BUN_IMAGE=harbor.netnic.cn/ai-hub/bun:1.4.5
```

这时基础镜像来自 Harbor，成品镜像仍推送到 `harbor.netnic.cn/ai-hub/toonflow:20261201-1`。默认 `BUN_IMAGE` 保持 `oven/bun:1.4.5`；直接使用 Docker 命令构建时可传入同名 `--build-arg`。同步的基础镜像平台须与 `PLATFORM` 一致。

如果需要让独立 builder 使用 Docker Hub 镜像加速服务，须单独[配置 BuildKit registry mirror](https://docs.docker.com/build/buildkit/configure/#registry-mirror)，不能仅依赖 Docker daemon 的加速配置。基础镜像问题解决后，构建仍需访问 Debian 软件源和 Bun 包依赖源；从 Harbor 拉取基础镜像不代表完整离线构建。

## 2. 配置并安装

在本地创建 `toonflowValues.yaml`（勿提交真实凭据）：

```yaml
image:
  repository: harbor.netnic.cn/ai-hub/toonflow
  tag: "20261201-1"
	pullPolicy: IfNotPresent
persistence:
  enabled: true
  size: 20Gi
  storageClass: "openebs-lvm"
imagePullSecrets:
  - name: harbor-secret

robot$aihub
HVrpi5IWldvLgl1tx0uomHmwzx9NtiOp

kubectl create secret docker-registry harbor-secret \
  --docker-server=harbor.netnic.cn \
  --docker-username='robot$aihub' \
  --docker-password='HVrpi5IWldvLgl1tx0uomHmwzx9NtiOp' \
  -n toonflow
```

`storageClass: ""` 使用集群默认 StorageClass；指定类名可选择存储；`"-"` 渲染为空 storageClassName，用于预先准备的静态卷。默认申请 ReadWriteOnce。若使用现有 PVC，请填写 `persistence.existingClaim`，该 PVC 必须在同一命名空间中，尺寸和访问模式由其自身决定。

```bash
helm lint charts/toonflow --strict -f values.yaml
renderDirectory=$(mktemp -d /tmp/codex-toonflow-helm-XXXXXX)
helm template tf charts/toonflow -n toonflow -f toonflowValues.yaml > "$renderDirectory/rendered.yaml"
# 检查模板后清理：rm -rf "$renderDirectory"
helm upgrade --install tf charts/toonflow -n toonflow \
  -f values.yaml --wait --timeout 15m
kubectl get pods,pvc,svc -n toonflow
kubectl port-forward -n toonflow svc/tf-toonflow 3000:3000
```

浏览器打开 `http://localhost:3000`，配置模型 API Key 后选择 `/app/data/workspaces/myProject` 开始使用。初始化容器会在数据卷中创建此目录，避免挂载空卷后镜像内的目录被覆盖。默认资源名为 `<release>-toonflow`，本例 release 为 `tf`。

Pod 以 Bun 镜像用户 UID/GID `1000:1000` 运行，通过 `fsGroup: 1000` 请求存储驱动设置卷权限。自定义镜像、已有数据或不支持 fsGroup 的存储，需要运维提前保证目录对该用户可写；可用 `podSecurityContext` 适配实际用户，不要直接让应用长期以 root 运行。容器的可写业务路径应位于 `/app/data`，其他路径不持久化。

## 3. 可选 Ingress

默认只创建 ClusterIP Service。当前独立服务的业务 Web/API 没有独立登录鉴权，开放给公网前须在反向代理配置身份认证及访问限制。以下片段应添加到本地 values，并将域名、TLS Secret 及认证 annotations 替换为入口实际配置后再发布：

```yaml
ingress:
  enabled: true
  className: nginx
  host: toonflow.example.com
  annotations:
    nginx.ingress.kubernetes.io/proxy-body-size: "200m"
    nginx.ingress.kubernetes.io/proxy-read-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-send-timeout: "3600"
    nginx.ingress.kubernetes.io/proxy-buffering: "off"
  tls:
    - secretName: toonflow-tls
      hosts: [toonflow.example.com]
```

请先配置 Ingress Controller、域名解析和同命名空间的 TLS Secret。示例 annotations 适用于 ingress-nginx；认证配置取决于入口采用的身份系统，示例本身没有开启认证。Ingress 将 `/` 及所有子路径原样转发到 `3000`，不要改写 API 路径。代理须允许 WebSocket/SSE 长连接和所需上传大小；其他控制器使用相应配置。

## 4. 参数参考

| 参数 | 默认值/说明 |
| --- | --- |
| `image.repository` / `image.tag` / `image.pullPolicy` | 自建镜像地址、标签、拉取策略 |
| `imagePullSecrets` | `[]`，引用同命名空间镜像凭据 |
| `persistence.enabled` | `true`；关闭时改用 emptyDir，Pod 重建会丢失数据，仅用于临时体验 |
| `persistence.existingClaim` | 空；填写时使用已有 PVC，Chart 不创建 PVC |
| `persistence.storageClass` / `size` / `accessModes` | 默认类、`20Gi`、`[ReadWriteOnce]` |
| `podSecurityContext` | 默认非 root、UID/GID/fsGroup 1000 |
| `resources` | 请求 500m CPU/1Gi 内存，内存上限 4Gi；按 FFmpeg 和生成负载调整 |
| `extraEnv` | Kubernetes EnvVar 数组，支持 `valueFrom` |
| `existingSecret` | 可选运行环境 Secret，经 `envFrom` 注入主容器 |
| `ingress.*` | 入口开关、className、host、annotations、tls |
| `nodeSelector` / `tolerations` / `affinity` | 调度配置，同时作用于初始化容器所在 Pod |

Chart 固定 `NODE_ENV=production`、`TOONFLOW_DATA_DIR=/app/data`、`TOONFLOW_SERVER_PORT=3000`；不要用 `extraEnv` 重复覆盖，避免持久化路径和 Service/探针失配。环境变量中的显式值优先于 Secret。模型密钥通常通过页面保存到数据卷的配置文件中，不能假定额外环境变量会自动写入页面设置。Secret 修改后须重启服务才能加载。

完整默认值见 `charts/toonflow/values.yaml`。Chart 不创建 ServiceAccount 或授予集群权限，也不需要额外数据库/Redis。

## 5. 升级、备份与恢复

备份应完整包含 `/app/data` 的配置、插件、项目和素材。先暂停提交任务，等待运行任务结束，再停服务并通过存储快照或运维备份工具复制卷；记录镜像标签、values 和快照版本。避免写入过程中直接复制数据造成不一致。

```bash
kubectl scale deployment/tf-toonflow -n toonflow --replicas=0
kubectl rollout status deployment/tf-toonflow -n toonflow --timeout=3m
# 完成卷备份，再修改 toonflowValues.yaml 中的 image.tag。
helm upgrade tf charts/toonflow -n toonflow -f toonflowValues.yaml --wait --timeout 15m
helm history tf -n toonflow
```

升级会恢复单副本，启动时沿用应用逻辑同步插件。回退前确认旧版能读取当前数据；必要时先恢复对应备份到新 PVC，在 values 中将 `persistence.existingClaim` 指向恢复后的卷。仅回退镜像可使用 `helm rollback tf <revision> -n toonflow --wait --timeout 15m`，但该命令不会恢复配置或工作区数据。

Chart 创建的 PVC 带有 `helm.sh/resource-policy: keep`，`helm uninstall tf -n toonflow` 保留 PVC；已有 PVC 也不归 Chart 删除。保留卷后重新安装时，推荐通过 `persistence.existingClaim: tf-toonflow-data` 显式接回，而不是再次创建同名 PVC。不要删除命名空间或 PVC 来排查故障；存储的回收策略与备份仍由运维管理。关闭持久化、切换 PVC、修改 StorageClass 不会自动迁移旧数据。

## 6. 验证与排查

```bash
kubectl logs -n toonflow deployment/tf-toonflow -c workspace
kubectl logs -n toonflow deployment/tf-toonflow -c toonflow
kubectl describe pod -n toonflow <pod名称>
kubectl describe pvc -n toonflow tf-toonflow-data
```

- Pod Pending：检查 StorageClass、PVC 绑定、资源请求及调度条件。
- 初始化容器 Permission denied：检查 PVC 根目录、fsGroup 支持情况及 UID/GID；已有卷需要由存储管理员修正权限。
- ImagePullBackOff：检查仓库、标签、架构和 `imagePullSecrets`。
- 页面 502、流式响应中断或上传失败：检查入口路径、长连接超时、缓冲和请求大小设置。
- 探针只检查端口和首页响应，不证明模型调用或工作区写入成功。页面创建项目并保存，重启 Pod 后确认项目和设置仍存在，再做一次实际模型请求以验收持久化和外部网络。

如需分发 Chart：`helm package charts/toonflow --destination "$(mktemp -d /tmp/codex-toonflow-package-XXXXXX)"`。生成的 `.tgz` 不含应用镜像和业务数据，离线环境须另行同步镜像、卷及必要的外部模型服务配置。
