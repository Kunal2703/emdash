output "instance_id" {
  value = aws_instance.bastion.id
}

output "public_ip" {
  value = aws_instance.bastion.public_ip
}

output "public_dns" {
  value = aws_instance.bastion.public_dns
}

output "iam_role_arn" {
  value = aws_iam_role.bastion.arn
}

output "ssm_command" {
  value = "aws ssm start-session --region ${var.region} --target ${aws_instance.bastion.id}"
}

output "security_group_id" {
  value = aws_security_group.bastion.id
}
