output "region" {
  value = var.region
}

output "cluster_name" {
  value = module.eks.cluster_name
}

output "cluster_endpoint" {
  value = module.eks.cluster_endpoint
}

output "media_bucket" {
  value = module.storage.bucket
}

output "secret_name" {
  value = module.secrets.secret_name
}

output "app_role_arn" {
  value = module.irsa_app.role_arn
}

output "external_secrets_role_arn" {
  value = module.irsa_external_secrets.role_arn
}

output "lb_controller_role_arn" {
  value = module.irsa_lb_controller.iam_role_arn
}

output "cluster_autoscaler_role_arn" {
  value = module.irsa_cluster_autoscaler.iam_role_arn
}

output "configure_kubectl" {
  value = "aws eks update-kubeconfig --region ${var.region} --name ${module.eks.cluster_name}"
}

output "bastion_instance_id" {
  value = module.bastion.instance_id
}

output "bastion_public_ip" {
  value = module.bastion.public_ip
}

output "bastion_ssm_command" {
  description = "Connect from a machine with the SSM plugin, or use the EC2 console Session Manager tab"
  value       = module.bastion.ssm_command
}
