output "address" {
  value = aws_db_instance.this.address
}

output "database_url" {
  description = "postgres:// connection string for emdash's postgres() adapter"
  value       = "postgres://${var.db_username}:${random_password.db.result}@${aws_db_instance.this.address}:5432/${var.db_name}?sslmode=${var.sslmode}"
  sensitive   = true
}

output "security_group_id" {
  value = aws_security_group.rds.id
}

output "master_secret_arn" { value = aws_secretsmanager_secret.master.arn }
output "master_secret_name" { value = aws_secretsmanager_secret.master.name }
