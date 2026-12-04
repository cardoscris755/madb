-- MySQL dump 10.13  Distrib 8.0.36
/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!50503 SET NAMES utf8mb4 */;
SET FOREIGN_KEY_CHECKS=0;
DROP TABLE IF EXISTS `admins`;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
CREATE TABLE `admins` (
  `id` int NOT NULL AUTO_INCREMENT,
  `nome` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `email` varchar(191) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `ativo` tinyint(1) NOT NULL DEFAULT '1',
  `nivel` enum('admin','vendedor','gestor') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'vendedor',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `admins_email_unique` (`email`),
  KEY `idx_nome` (`nome`(50))
) ENGINE=InnoDB AUTO_INCREMENT=412 DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Usuários do sistema';
CREATE TABLE `negociacao_contempladas` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `codigoJuncao` varchar(45) DEFAULT NULL,
  `idVendedor` bigint unsigned DEFAULT NULL COMMENT 'vendedor (admins.id)',
  `valor` decimal(14,2) NOT NULL DEFAULT '0.00',
  `obs` longtext,
  `dados` json DEFAULT NULL,
  `status` varchar(30) NOT NULL DEFAULT 'aberta',
  `taxa` double(8,2) DEFAULT NULL,
  `flag` bit(1) DEFAULT b'0',
  `dt` date DEFAULT '2020-01-01',
  PRIMARY KEY (`id`),
  KEY `idx_juncao` (`codigoJuncao`),
  KEY `fk_vend` (`idVendedor`),
  FULLTEXT KEY `ft_obs` (`obs`),
  CONSTRAINT `fk_vend` FOREIGN KEY (`idVendedor`) REFERENCES `admins` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE `links` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `codigo_juncao` varchar(191) NOT NULL,
  `id_negociacao` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `k1` (`codigo_juncao`),
  CONSTRAINT `fk_j` FOREIGN KEY (`codigo_juncao`) REFERENCES `negociacao_contempladas` (`codigoJuncao`)
) ENGINE=InnoDB;
CREATE TABLE `sem_pk` (
  `a` int DEFAULT NULL,
  `b` mediumtext
) ENGINE=MyISAM;
LOCK TABLES `admins` WRITE;
INSERT INTO `admins` VALUES (1,'x; y','a@b.c',1,'admin',NULL,NULL);
UNLOCK TABLES;
