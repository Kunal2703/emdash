# platform — in-cluster controllers (Helm)

Installed with the Helm CLI **after** `terraform apply` creates the cluster and
the IRSA roles. Fill each values file's placeholders from `terraform output`.

```bash
# point kubectl at the new cluster
eval "$(terraform -chdir=../terraform/environments/sandbox output -raw configure_kubectl)"

helm repo add eks https://aws.github.io/eks-charts
helm repo add autoscaler https://kubernetes.github.io/autoscaler
helm repo add external-secrets https://charts.external-secrets.io
helm repo add metrics-server https://kubernetes-sigs.github.io/metrics-server/
helm repo update

# 1. AWS Load Balancer Controller (creates ALBs from Ingress)
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system -f values/aws-load-balancer-controller.yaml

# 2. Cluster Autoscaler (drives the node-group ASG)
helm upgrade --install cluster-autoscaler autoscaler/cluster-autoscaler \
  -n kube-system -f values/cluster-autoscaler.yaml

# 3. External Secrets Operator (+ CRDs)
helm upgrade --install external-secrets external-secrets/external-secrets \
  -n external-secrets --create-namespace --set installCRDs=true \
  -f values/external-secrets.yaml

# 4. metrics-server (REQUIRED for the HPA to autoscale — without it the HPA
#    reads cpu:<unknown> and stays at minReplicas)
helm upgrade --install metrics-server metrics-server/metrics-server \
  -n kube-system -f values/metrics-server.yaml

# 5. The ClusterSecretStore the emdash chart reads from
kubectl apply -f cluster-secret-store.yaml
```

Verify before deploying the app:

```bash
kubectl get deploy -n kube-system aws-load-balancer-controller metrics-server
kubectl get clustersecretstore aws-secretsmanager           # expect READY=True
kubectl top nodes                                            # confirms metrics-server works
```
